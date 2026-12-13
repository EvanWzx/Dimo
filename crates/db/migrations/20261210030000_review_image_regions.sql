CREATE TABLE review_image_regions (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    review_round INTEGER NOT NULL CHECK (review_round >= 1),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    anchor_json TEXT NOT NULL CHECK (json_valid(anchor_json)),
    file_path TEXT GENERATED ALWAYS AS (json_extract(anchor_json, '$.file_path')) VIRTUAL NOT NULL,
    head_sha256 TEXT GENERATED ALWAYS AS (json_extract(anchor_json, '$.head_sha256')) VIRTUAL NOT NULL,
    marker_index INTEGER GENERATED ALWAYS AS (json_extract(anchor_json, '$.marker_index')) VIRTUAL NOT NULL
);
CREATE INDEX idx_review_image_regions_work_file
    ON review_image_regions (work_item_id, file_path, review_round);
CREATE TABLE review_image_region_links (
    annotation_id TEXT NOT NULL REFERENCES review_annotations(id) ON DELETE CASCADE,
    region_id TEXT NOT NULL REFERENCES review_image_regions(id) ON DELETE CASCADE,
    PRIMARY KEY (annotation_id, region_id)
);
CREATE INDEX idx_review_image_region_links_region ON review_image_region_links (region_id);

-- Existing closed reviews keep their recorded anchors. Lift the editable
-- geometry out of open reviews before replacing their anchors with file anchors.
WITH editable AS (
    SELECT a.* FROM review_annotations a
    WHERE a.anchor_kind = 'image_region' AND a.state != 'sent'
      AND NOT EXISTS (
          SELECT 1 FROM review_submissions s
          WHERE s.work_item_id = a.work_item_id AND s.review_round = a.review_round
      )
), extras AS (
    SELECT a.id, a.work_item_id, a.review_round, a.anchor_json, e.key AS ordinal,
           e.value AS geometry
    FROM editable a JOIN json_each(a.anchor_json, '$.extra_regions') e
), numbered AS (
    SELECT e.*,
           ROW_NUMBER() OVER (
               PARTITION BY e.work_item_id, json_extract(e.anchor_json, '$.file_path')
               ORDER BY e.review_round, e.id, e.ordinal
           ) + (
               SELECT MAX(CAST(json_extract(a.anchor_json, '$.marker_index') AS INTEGER))
               FROM editable a WHERE a.work_item_id = e.work_item_id
                   AND json_extract(a.anchor_json, '$.file_path') = json_extract(e.anchor_json, '$.file_path')
           ) AS new_marker
    FROM extras e
)
INSERT INTO review_image_regions (id, work_item_id, review_round, anchor_json)
SELECT id || ':0', work_item_id, review_round, json_remove(anchor_json, '$.extra_regions')
FROM editable
UNION ALL
SELECT id || ':' || (ordinal + 1), work_item_id, review_round,
       json_set(json_patch(json_remove(anchor_json, '$.extra_regions', '$.points_norm'), geometry),
                '$.marker_index', new_marker)
FROM numbered;

INSERT INTO review_image_region_links (annotation_id, region_id)
SELECT substr(id, 1, instr(id, ':') - 1), id FROM review_image_regions;

UPDATE review_annotations
SET anchor_kind = 'artifact',
    anchor_json = json_object('v', 1, 'file_path', json_extract(anchor_json, '$.file_path'))
WHERE id IN (SELECT annotation_id FROM review_image_region_links);

-- Submission and legacy readers consume note anchors projected from the links.
CREATE VIEW review_annotation_anchors AS
SELECT a.id, a.work_item_id, a.artifact_id, a.review_round,
       CASE WHEN primary_region.id IS NULL THEN a.anchor_kind ELSE 'image_region' END AS anchor_kind,
       CASE WHEN primary_region.id IS NULL THEN a.anchor_json ELSE
           json_set(primary_region.anchor_json, '$.extra_regions', json((
               SELECT json_group_array(json(extra.anchor_json))
               FROM (
                   SELECT json_remove(r.anchor_json, '$.v', '$.file_path', '$.head_sha256',
                                      '$.natural_width', '$.natural_height', '$.base_label') AS anchor_json
                   FROM review_image_region_links l JOIN review_image_regions r ON r.id = l.region_id
                   WHERE l.annotation_id = a.id AND r.id != primary_region.id
                   ORDER BY r.marker_index, r.id
               ) extra
           )))
       END AS anchor_json,
       a.body, a.state, a.submission_id, a.created_at, a.updated_at
FROM review_annotations a
LEFT JOIN review_image_regions primary_region ON primary_region.id = (
    SELECT r.id FROM review_image_region_links l JOIN review_image_regions r ON r.id = l.region_id
    WHERE l.annotation_id = a.id ORDER BY r.marker_index, r.id LIMIT 1
);
