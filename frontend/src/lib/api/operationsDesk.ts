import type {
  ArtifactProvenanceView,
  EnsureStageGroupSpaceResult,
  MasterTalkSummary,
  OfficeTopologySnapshot,
  OperationsDeskInboxResponse,
  OperationsDeskSnapshot,
  ReviewArtifactResult,
  WorkCreateResult,
  WorkItemArtifactApprovalState,
  WorkItemArtifactSourceKind,
  WorkItemStatus,
  WorkItemView,
  WriteAccess,
} from 'shared/types';

import { getBackendTransport } from '@/lib/transport';

export interface OpsDeskCreateWorkItemParams {
  projectId: string;
  title: string;
  summary?: string;
  deskStageId?: string | null;
  createdBy?: string;
  initialMemberIds?: string[];
  autoActivate?: boolean;
}

export interface OpsDeskTransitionWorkItemParams {
  workItemId: string;
  targetStatus: WorkItemStatus;
  approvalNote?: string | null;
}

export interface OpsDeskAssignBotParams {
  workItemId: string;
  memberId: string;
  agentSessionId?: string | null;
  agentTaskId?: string | null;
  workspaceId?: string | null;
  overrideSkills?: string[];
  overrideMcps?: string[];
  writeAccess?: WriteAccess | null;
  autoActivate?: boolean;
}

export interface OpsDeskReleaseBotParams {
  workItemId: string;
  memberId: string;
}

export interface OpsDeskAddArtifactParams {
  workItemId: string;
  deskStageId?: string | null;
  sourceKind: WorkItemArtifactSourceKind;
  title: string;
  relativePath: string;
  sourceMemberId?: string | null;
}

export interface OpsDeskCreateWorkParams {
  projectId: string;
  title: string;
  flowBlueprintRef?: string | null;
}

export const operationsDeskApi = {
  async listInbox(
    options: { projectId?: string | null; includeCompleted?: boolean } = {}
  ): Promise<OperationsDeskInboxResponse> {
    return (await getBackendTransport().call('ops_desk.inbox.list', {
      ...(options.projectId?.trim()
        ? { projectId: options.projectId.trim() }
        : {}),
      ...(options.includeCompleted !== undefined
        ? { includeCompleted: options.includeCompleted }
        : {}),
    })) as OperationsDeskInboxResponse;
  },

  async getSnapshot(
    projectId: string,
    includeArchived = false
  ): Promise<OperationsDeskSnapshot> {
    return (await getBackendTransport().call('ops_desk.snapshot.get', {
      projectId,
      includeArchived,
    })) as OperationsDeskSnapshot;
  },

  async listWorkItems(
    projectId: string,
    options: { status?: WorkItemStatus; includeArchived?: boolean } = {}
  ): Promise<WorkItemView[]> {
    const res = (await getBackendTransport().call('ops_desk.work_item.list', {
      projectId,
      ...(options.status ? { status: options.status } : {}),
      ...(options.includeArchived !== undefined
        ? { includeArchived: options.includeArchived }
        : {}),
    })) as { items?: WorkItemView[] };
    return Array.isArray(res?.items) ? res.items : [];
  },

  async getWorkItem(id: string): Promise<WorkItemView> {
    const res = (await getBackendTransport().call('ops_desk.work_item.get', {
      id,
    })) as { item: WorkItemView };
    return res.item;
  },

  async createWorkItem(
    params: OpsDeskCreateWorkItemParams
  ): Promise<WorkItemView> {
    const res = (await getBackendTransport().call('ops_desk.work_item.create', {
      projectId: params.projectId,
      title: params.title,
      summary: params.summary ?? '',
      ...(params.deskStageId ? { deskStageId: params.deskStageId } : {}),
      ...(params.createdBy ? { createdBy: params.createdBy } : {}),
      ...(params.initialMemberIds && params.initialMemberIds.length > 0
        ? { initialMemberIds: params.initialMemberIds }
        : {}),
      ...(params.autoActivate !== undefined
        ? { autoActivate: params.autoActivate }
        : {}),
    })) as { item: WorkItemView };
    return res.item;
  },

  async transitionWorkItem(
    params: OpsDeskTransitionWorkItemParams
  ): Promise<WorkItemView> {
    const res = (await getBackendTransport().call(
      'ops_desk.work_item.transition',
      {
        workItemId: params.workItemId,
        targetStatus: params.targetStatus,
        ...(params.approvalNote ? { approvalNote: params.approvalNote } : {}),
      }
    )) as { item: WorkItemView };
    return res.item;
  },

  async assignBot(params: OpsDeskAssignBotParams): Promise<WorkItemView> {
    const res = (await getBackendTransport().call('ops_desk.work_item.assign', {
      workItemId: params.workItemId,
      memberId: params.memberId,
      ...(params.agentSessionId
        ? { agentSessionId: params.agentSessionId }
        : {}),
      ...(params.agentTaskId ? { agentTaskId: params.agentTaskId } : {}),
      ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      ...(params.overrideSkills && params.overrideSkills.length > 0
        ? { overrideSkills: params.overrideSkills }
        : {}),
      ...(params.overrideMcps && params.overrideMcps.length > 0
        ? { overrideMcps: params.overrideMcps }
        : {}),
      ...(params.writeAccess ? { writeAccess: params.writeAccess } : {}),
      ...(params.autoActivate !== undefined
        ? { autoActivate: params.autoActivate }
        : {}),
    })) as { item: WorkItemView };
    return res.item;
  },

  async releaseBot(params: OpsDeskReleaseBotParams): Promise<WorkItemView> {
    const res = (await getBackendTransport().call(
      'ops_desk.work_item.release',
      {
        workItemId: params.workItemId,
        memberId: params.memberId,
      }
    )) as { item: WorkItemView };
    return res.item;
  },

  async addArtifact(params: OpsDeskAddArtifactParams): Promise<WorkItemView> {
    const res = (await getBackendTransport().call('ops_desk.artifact.add', {
      workItemId: params.workItemId,
      ...(params.deskStageId ? { deskStageId: params.deskStageId } : {}),
      sourceKind: params.sourceKind,
      title: params.title,
      relativePath: params.relativePath,
      ...(params.sourceMemberId
        ? { sourceMemberId: params.sourceMemberId }
        : {}),
    })) as { item: WorkItemView };
    return res.item;
  },

  async getOfficeTopology(projectId: string): Promise<OfficeTopologySnapshot> {
    return (await getBackendTransport().call('ops_desk.topology.get', {
      projectId,
    })) as OfficeTopologySnapshot;
  },

  async createWork(params: OpsDeskCreateWorkParams): Promise<WorkCreateResult> {
    return (await getBackendTransport().call('ops_desk.work.create', {
      projectId: params.projectId,
      title: params.title,
      ...(params.flowBlueprintRef
        ? { flowBlueprintRef: params.flowBlueprintRef }
        : {}),
    })) as WorkCreateResult;
  },

  async getArtifactProvenance(params: {
    artifactId: string;
    projectId?: string | null;
  }): Promise<ArtifactProvenanceView> {
    return (await getBackendTransport().call('ops_desk.artifact.provenance', {
      artifactId: params.artifactId,
      ...(params.projectId ? { projectId: params.projectId } : {}),
    })) as ArtifactProvenanceView;
  },

  async reviewArtifact(params: {
    artifactId: string;
    decision: Exclude<WorkItemArtifactApprovalState, 'pending'>;
    approvalNote?: string | null;
    transitionWorkItem?: boolean;
  }): Promise<ReviewArtifactResult> {
    return (await getBackendTransport().call('ops_desk.artifact.review', {
      artifactId: params.artifactId,
      decision: params.decision,
      ...(params.approvalNote ? { approvalNote: params.approvalNote } : {}),
      ...(params.transitionWorkItem !== undefined
        ? { transitionWorkItem: params.transitionWorkItem }
        : {}),
    })) as ReviewArtifactResult;
  },

  async ensureStageGroupSpace(params: {
    projectId: string;
    stageKey: string;
    workspaceId?: string | null;
  }): Promise<EnsureStageGroupSpaceResult> {
    return (await getBackendTransport().call(
      'ops_desk.stage.ensure_group_space',
      {
        projectId: params.projectId,
        stageKey: params.stageKey,
        ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      }
    )) as EnsureStageGroupSpaceResult;
  },

  async listMasterTalks(
    workspaceId: string,
    includeArchived = true
  ): Promise<MasterTalkSummary[]> {
    const res = (await getBackendTransport().call('ops_desk.master_talk.list', {
      workspaceId,
      includeArchived,
    })) as { talks?: MasterTalkSummary[] };
    return Array.isArray(res?.talks) ? res.talks : [];
  },

  async createMasterTalk(params: {
    workspaceId: string;
    projectId?: string | null;
    title?: string | null;
  }): Promise<MasterTalkSummary> {
    return (await getBackendTransport().call('ops_desk.master_talk.create', {
      workspaceId: params.workspaceId,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.title?.trim() ? { title: params.title.trim() } : {}),
    })) as MasterTalkSummary;
  },

  async renameMasterTalk(
    talkId: string,
    title: string
  ): Promise<MasterTalkSummary> {
    return (await getBackendTransport().call('ops_desk.master_talk.rename', {
      talkId,
      title,
    })) as MasterTalkSummary;
  },

  async archiveMasterTalk(
    talkId: string,
    archived: boolean
  ): Promise<MasterTalkSummary> {
    return (await getBackendTransport().call('ops_desk.master_talk.archive', {
      talkId,
      archived,
    })) as MasterTalkSummary;
  },

  async deleteMasterTalk(talkId: string): Promise<void> {
    await getBackendTransport().call('ops_desk.master_talk.delete', {
      talkId,
    });
  },
};
