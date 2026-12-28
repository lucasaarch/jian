/** A folder by its last name, as the sidebar and the chooser call it. */
export const folderName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path;

/** A repository by its own name, without its owner, so it meets a folder of that name. */
export const repositoryName = (name: string) => name.split('/').pop() || name;
