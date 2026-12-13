/* kestrel-drop UID GID COMMAND [ARGS...]
   Drops to the given user and group, then runs COMMAND. PostgreSQL refuses
   to run as root, so the sandbox uses this instead of a shell helper. */
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <grp.h>

int main(int argc, char **argv) {
    if (argc < 4) {
        fprintf(stderr, "usage: kestrel-drop UID GID COMMAND [ARGS...]\n");
        return 2;
    }
    uid_t uid = (uid_t)strtoul(argv[1], NULL, 10);
    gid_t gid = (gid_t)strtoul(argv[2], NULL, 10);

    if (setgroups(0, NULL) != 0 || setgid(gid) != 0 || setuid(uid) != 0) {
        perror("kestrel-drop: cannot drop privileges");
        return 1;
    }
    execvp(argv[3], &argv[3]);
    perror("kestrel-drop: exec");
    return 127;
}
