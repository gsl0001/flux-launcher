/**
 * "D:\vids\gola\mini-ready\foo.m4v" → "D:\vids\gola\mini-ready".
 *
 * A path with no separator — a Store app's AUMID — is its own answer, and a file
 * sitting in a drive root keeps the trailing slash so it reads as "C:\" and not
 * as the drive letter on its own.
 *
 * Its own module so a source can build a subtitle without importing
 * `buildResults`, which imports the sources.
 */
export const dirname = (path: string) => {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (cut <= 0) return path;
  const dir = path.slice(0, cut);
  return dir.endsWith(":") ? `${dir}\\` : dir;
};
