// macOS process-wide disk I/O charged by the kernel. The Electron main process owns these SQLite connections.
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  struct rusage_info_v2 usage = {0};
  if (proc_pid_rusage(atoi(argv[1]), RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) return 1;
  printf("{\"bytesRead\":%llu,\"bytesWritten\":%llu}\n", usage.ri_diskio_bytesread,
         usage.ri_diskio_byteswritten);
  return 0;
}
