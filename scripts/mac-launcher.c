/*
 * CFBundleExecutable of the packaged macOS app (scripts/mac-launcher.cjs installs it).
 * Electron reads ELECTRON_RUN_AS_NODE before any JS runs, so an Orkumo opened from an agent shell that carries it
 * (`open -a Orkumo`, a restart) would start as plain Node and quit at once. Without arguments, which is how
 * LaunchServices and a restart start the app, this drops the variable and execs the real binary next to it.
 * With a script argument it keeps it: CLI wrappers of older versions run this path as Node on purpose.
 */
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define REAL_SUFFIX "-app"

static int launched_by_finder(int argc, char **argv) {
  for (int i = 1; i < argc; i++) {
    if (strncmp(argv[i], "-psn_", 5) != 0) return 0;
  }
  return 1;
}

int main(int argc, char **argv) {
  char called[PATH_MAX];
  uint32_t size = sizeof called;
  if (_NSGetExecutablePath(called, &size) != 0) return 127;
  // the path as called may be a symlink: the real binary sits next to the launcher itself
  char self[PATH_MAX];
  if (!realpath(called, self)) return 127;
  char real[PATH_MAX + sizeof REAL_SUFFIX];
  snprintf(real, sizeof real, "%s%s", self, REAL_SUFFIX);
  if (launched_by_finder(argc, argv)) unsetenv("ELECTRON_RUN_AS_NODE");
  argv[0] = real;
  execv(real, argv);
  perror(real);
  return 127;
}
