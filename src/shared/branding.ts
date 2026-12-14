/** User-visible product name. Internal identifiers (package name, IPC API, URL schemes) stay `openbot`. */
export const APP_NAME = "Bastion";

/**
 * Folders under the OS application-data directory that hold existing user data. They keep their
 * pre-Bastion names so renaming the product never moves or orphans an installation's data.
 */
export const USER_DATA_FOLDER = "OpenBot";
export const DEVELOPMENT_USER_DATA_FOLDER = "OpenBot Dev";

/** The GitHub repository that publishes Bastion releases (electron-builder.yml `publish`). */
export const RELEASE_REPOSITORY = { owner: "luizbmendonca", repo: "openbot" } as const;
