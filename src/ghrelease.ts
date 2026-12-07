import * as fs from 'fs';

import * as github from '@actions/github';

export interface Release {
  id: number;
  upload_url: string;
  html_url: string;
  tag_name: string;
  name: string;
  body: string;
  target_commitish: string;
  draft: boolean;
  prerelease: boolean;
}

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
}

export const getRelease = async (octokit: ReturnType<typeof github.getOctokit>, idOrTag: number | string): Promise<Release> => {
  const repo = github.context.repo;
  try {
    const response = typeof idOrTag === 'number' ? await octokit.rest.repos.getRelease({...repo, release_id: idOrTag}) : await octokit.rest.repos.getReleaseByTag({...repo, tag: idOrTag});
    return response.data as Release;
  } catch (error) {
    throw new Error(`Cannot get release ${idOrTag}: ${error}`, {cause: error});
  }
};

export const getReleaseAssets = async (octokit: ReturnType<typeof github.getOctokit>, release: Release, patterns: Array<string>): Promise<Array<ReleaseAsset>> => {
  return (
    await octokit
      .paginate(octokit.rest.repos.listReleaseAssets, {
        ...github.context.repo,
        release_id: release.id
      })
      .catch(error => {
        throw new Error(`Cannot list assets for release ${release.tag_name}: ${error}`);
      })
  ).filter(function (asset) {
    return patterns.some(function (pattern) {
      return asset.name.match(pattern);
    });
  });
};

export const downloadReleaseAsset = async (octokit: ReturnType<typeof github.getOctokit>, asset: ReleaseAsset, downloadPath: string, retrycb?: (msg: string) => void): Promise<string> => {
  const retries = 10;
  const assetPath = await octokit.rest.repos
    .getReleaseAsset({
      ...github.context.repo,
      asset_id: asset.id,
      headers: {
        accept: 'application/octet-stream'
      },
      request: {
        retries: retries,
        retryAfter: 2
      }
    })
    .then(downloadAsset => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      fs.writeFileSync(downloadPath, Buffer.from(downloadAsset.data as any), 'binary');
      return downloadPath;
    })
    .catch(err => {
      if (retrycb && err.request.request && err.request.request.retryCount) {
        retrycb(`Download request failed: ${err}. Retrying (${err.request.request.retryCount}/${retries})...`);
        if (err.request.request.retryCount >= retries) {
          throw new Error(`Cannot download release asset ${asset.name} (${asset.id}): ${err}`);
        }
      }
      if (!err.request.request || err.request.request.retryCount >= retries) {
        throw new Error(`Cannot download release asset ${asset.name} (${asset.id}): ${err}`);
      }
    });
  if (!assetPath) {
    throw new Error(`Cannot download release asset ${asset.name} (${asset.id})`);
  }
  return assetPath;
};

export const updateReleaseBody = async (octokit: ReturnType<typeof github.getOctokit>, release: Release): Promise<Release> => {
  return (
    await octokit.rest.repos
      .updateRelease({
        ...github.context.repo,
        release_id: release.id,
        body: release.body
      })
      .catch(error => {
        throw new Error(`Cannot update release body: ${error}`);
      })
  ).data as Release;
};
