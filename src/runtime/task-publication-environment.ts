/** Only OS and GitHub CLI session configuration crosses the process boundary. */
export function githubEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    HOME: process.env['HOME'],
    USERPROFILE: process.env['USERPROFILE'],
    APPDATA: process.env['APPDATA'],
    LOCALAPPDATA: process.env['LOCALAPPDATA'],
    XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
    GH_CONFIG_DIR: process.env['GH_CONFIG_DIR'],
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
  };
}
