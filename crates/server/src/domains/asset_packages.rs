//! Thin domain command adapter for L2 `AssetPackage` registry and `ExportSanitizer`
//! (`asset.package.*`, Iteration I3).

use api_types::AssetKind;
use application::{ApplicationError, DomainCommand};
use conversations::asset_registry::{AssetRegistryService, DryRunExportRequest};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{ServerApplicationDomains, internal_error, parse};

pub(crate) fn is_asset_package_domain_command(command: DomainCommand) -> bool {
    matches!(
        command,
        DomainCommand::AssetPackageList
            | DomainCommand::AssetPackageGet
            | DomainCommand::AssetPackageSync
            | DomainCommand::AssetPackageExport
            | DomainCommand::AssetPackageExportZip
            | DomainCommand::AssetPackageImportZip
            | DomainCommand::AssetPackageSetEnabled
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AssetPackageListArgs {
    #[serde(default, alias = "kind")]
    kind: Option<String>,
    #[serde(default, alias = "enabled_only")]
    enabled_only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetPackageGetArgs {
    #[serde(alias = "asset_id", alias = "assetId")]
    id: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AssetPackageSyncArgs {
    #[serde(default = "default_true", alias = "include_builtins")]
    include_builtins: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AssetPackageExportArgs {
    #[serde(default, alias = "asset_id")]
    asset_id: Option<String>,
    #[serde(default, alias = "member_id")]
    member_id: Option<String>,
    #[serde(default, alias = "manifest_json")]
    manifest_json: Option<String>,
    #[serde(default, alias = "forbidden_terms")]
    forbidden_terms: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetPackageExportZipArgs {
    #[serde(default, alias = "asset_ids")]
    asset_ids: Vec<String>,
    #[serde(default, alias = "root_asset_id")]
    root_asset_id: Option<String>,
    #[serde(default, alias = "file_name")]
    file_name: Option<String>,
    #[serde(default, alias = "forbidden_terms")]
    forbidden_terms: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetPackageImportZipArgs {
    #[serde(alias = "zip_base64")]
    zip_base64: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetPackageSetEnabledArgs {
    #[serde(alias = "asset_id", alias = "assetId")]
    id: String,
    enabled: bool,
}

fn default_true() -> bool {
    true
}

impl ServerApplicationDomains {
    pub(crate) async fn execute_asset_package_command(
        &self,
        command: DomainCommand,
        args: Value,
    ) -> Result<Value, ApplicationError> {
        let service = AssetRegistryService::new(self.pool.clone());
        match command {
            DomainCommand::AssetPackageList => {
                let parsed: AssetPackageListArgs = if args.is_null() {
                    AssetPackageListArgs::default()
                } else {
                    parse(args)?
                };
                let kind = match parsed.kind.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(raw) => Some(AssetKind::parse(raw).ok_or_else(|| {
                        ApplicationError::bad_request(format!("unrecognized asset kind '{raw}'"))
                    })?),
                    None => None,
                };
                let packages = service
                    .list_packages(kind, parsed.enabled_only)
                    .await
                    .map_err(|err| internal_error(err.message))?;
                Ok(json!({ "packages": packages }))
            }
            DomainCommand::AssetPackageGet => {
                let parsed: AssetPackageGetArgs = parse(args)?;
                let package = service
                    .get_package(&parsed.id)
                    .await
                    .map_err(|err| internal_error(err.message))?;
                Ok(json!({ "package": package }))
            }
            DomainCommand::AssetPackageSync => {
                let parsed: AssetPackageSyncArgs = if args.is_null() {
                    AssetPackageSyncArgs::default()
                } else {
                    parse(args)?
                };
                // Restrict remote/UI sync strictly to host-configured default roots (never arbitrary caller paths).
                let summary = service
                    .sync_local_roots(&[], parsed.include_builtins)
                    .await
                    .map_err(|err| internal_error(err.message))?;
                serde_json::to_value(summary).map_err(internal_error)
            }
            DomainCommand::AssetPackageExport => {
                let parsed: AssetPackageExportArgs = parse(args)?;
                let report = service
                    .dry_run_export(DryRunExportRequest {
                        asset_id: parsed.asset_id,
                        member_id: parsed.member_id,
                        manifest_json: parsed.manifest_json,
                        forbidden_terms: parsed.forbidden_terms,
                    })
                    .await
                    .map_err(|err| {
                        if err.code == "invalid_argument" {
                            ApplicationError::bad_request(err.message)
                        } else if err.code == "not_found" {
                            ApplicationError::not_found(err.message)
                        } else {
                            internal_error(err.message)
                        }
                    })?;
                serde_json::to_value(report).map_err(internal_error)
            }
            DomainCommand::AssetPackageExportZip => {
                let parsed: AssetPackageExportZipArgs = parse(args)?;
                let result = service
                    .export_zip(
                        &parsed.asset_ids,
                        parsed.root_asset_id.as_deref(),
                        parsed.file_name.as_deref(),
                        &parsed.forbidden_terms,
                    )
                    .await
                    .map_err(|err| {
                        if err.code == "invalid_argument" {
                            ApplicationError::bad_request(err.message)
                        } else if err.code == "not_found" {
                            ApplicationError::not_found(err.message)
                        } else {
                            internal_error(err.message)
                        }
                    })?;
                serde_json::to_value(result).map_err(internal_error)
            }
            DomainCommand::AssetPackageImportZip => {
                let parsed: AssetPackageImportZipArgs = parse(args)?;
                let result = service
                    .import_zip(&parsed.zip_base64, None)
                    .await
                    .map_err(|err| {
                        if err.code == "invalid_argument" {
                            ApplicationError::bad_request(err.message)
                        } else {
                            internal_error(err.message)
                        }
                    })?;
                serde_json::to_value(result).map_err(internal_error)
            }
            DomainCommand::AssetPackageSetEnabled => {
                let parsed: AssetPackageSetEnabledArgs = parse(args)?;
                let package = service
                    .set_enabled(&parsed.id, parsed.enabled)
                    .await
                    .map_err(|err| {
                        if err.code == "not_found" {
                            ApplicationError::not_found(err.message)
                        } else {
                            internal_error(err.message)
                        }
                    })?;
                Ok(json!({ "package": package }))
            }
            _ => unreachable!("non-asset command routed to execute_asset_package_command"),
        }
    }
}
