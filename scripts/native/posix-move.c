#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
    if (argc != 4 || strcmp(argv[1], "--move-exclusive") || argv[2][0] != '/' || argv[3][0] != '/') return 12;
#ifdef __APPLE__
    int result = renamex_np(argv[2], argv[3], RENAME_EXCL);
#else
    int result = renameat2(AT_FDCWD, argv[2], AT_FDCWD, argv[3], RENAME_NOREPLACE);
#endif
    if (!result) return 0;
    return errno == EEXIST || errno == ENOTEMPTY ? 10 : errno == EXDEV ? 11 : 12;
}
