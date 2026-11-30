/** The directory name `claude` gives a working directory under `<config dir>/projects/`: every character that is not a letter or digit becomes `-`. */
export function claudeProjectSlug(absPath: string): string {
  return absPath.replace(/[^A-Za-z0-9]/g, "-");
}
