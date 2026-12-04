import type {
  AssetBundleExportResult,
  AssetBundleImportResult,
  AssetKind,
  AssetPackageSyncSummary,
  AssetPackageView,
  ExportSanitizeReport,
} from 'shared/types';

import { getBackendTransport } from '@/lib/transport';

export interface AssetPackageListParams {
  kind?: AssetKind;
  enabledOnly?: boolean;
}

export interface AssetPackageExportParams {
  assetId?: string;
  memberId?: string;
  manifestJson?: string;
  forbiddenTerms?: string[];
}

export interface AssetPackageExportZipParams {
  assetIds: string[];
  rootAssetId?: string;
  fileName?: string;
  forbiddenTerms?: string[];
}

export const assetPackagesApi = {
  async list(params: AssetPackageListParams = {}): Promise<AssetPackageView[]> {
    const res = (await getBackendTransport().call('asset.package.list', {
      ...(params.kind ? { kind: params.kind } : {}),
      ...(params.enabledOnly !== undefined
        ? { enabledOnly: params.enabledOnly }
        : {}),
    })) as { packages?: AssetPackageView[] };
    return Array.isArray(res?.packages) ? res.packages : [];
  },

  async get(id: string): Promise<AssetPackageView | null> {
    const res = (await getBackendTransport().call('asset.package.get', {
      id,
    })) as { package?: AssetPackageView | null };
    return res?.package ?? null;
  },

  async sync(): Promise<AssetPackageSyncSummary> {
    return (await getBackendTransport().call('asset.package.sync', {
      includeBuiltins: true,
    })) as AssetPackageSyncSummary;
  },

  async dryRunExport(
    params: AssetPackageExportParams
  ): Promise<ExportSanitizeReport> {
    return (await getBackendTransport().call('asset.package.export', {
      ...(params.assetId ? { assetId: params.assetId } : {}),
      ...(params.memberId ? { memberId: params.memberId } : {}),
      ...(params.manifestJson ? { manifestJson: params.manifestJson } : {}),
      ...(params.forbiddenTerms && params.forbiddenTerms.length > 0
        ? { forbiddenTerms: params.forbiddenTerms }
        : {}),
    })) as ExportSanitizeReport;
  },

  async exportZip(
    params: AssetPackageExportZipParams
  ): Promise<AssetBundleExportResult> {
    return (await getBackendTransport().call('asset.package.export_zip', {
      assetIds: params.assetIds,
      ...(params.rootAssetId ? { rootAssetId: params.rootAssetId } : {}),
      ...(params.fileName ? { fileName: params.fileName } : {}),
      ...(params.forbiddenTerms && params.forbiddenTerms.length > 0
        ? { forbiddenTerms: params.forbiddenTerms }
        : {}),
    })) as AssetBundleExportResult;
  },

  async importZip(zipBase64: string): Promise<AssetBundleImportResult> {
    return (await getBackendTransport().call('asset.package.import_zip', {
      zipBase64,
    })) as AssetBundleImportResult;
  },

  async setEnabled(id: string, enabled: boolean): Promise<AssetPackageView> {
    const res = (await getBackendTransport().call('asset.package.set_enabled', {
      id,
      enabled,
    })) as { package: AssetPackageView };
    return res.package;
  },
};
