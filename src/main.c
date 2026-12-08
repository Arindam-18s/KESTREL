// #include <stdio.h>
// #include <stdlib.h>
// #include <unistd.h>
// #include <sys/wait.h>

// int main(int argc, char *argv[])
// {
//     if (argc < 2) {
//         printf("Usage: kestrel <command>\n");
//         return 1;
//     }
//     printf("KESTREL: Starting a process...\n");
//     pid_t pid = fork();                 // 	Creates a child process
//     if (pid < 0) {
//         perror("fork failed");
//         return 1;
//     }
//     if (pid == 0) {
//         execvp(argv[1], &argv[1]);      // 	Replaces the child process with the requested program

//         perror("execvp failed");
//         exit(1);
//     }
//     int status;
//     waitpid(pid, &status, 0);           // 	Makes the parent wait for the child to finish
//     printf("KESTREL: Process finished.\n");
//     return 0;
// }

// ----------------------------------------------------------------------------------------------

// #define _GNU_SOURCE

// #include <stdio.h>
// #include <stdlib.h>
// #include <string.h>
// #include <unistd.h>
// #include <sched.h>
// #include <signal.h>
// #include <sys/mount.h>
// #include <sys/wait.h>

// #define STACK_SIZE (1024 * 1024)

// struct container_args {
//     char **command;
// };

// int container_main(void *arg)
// {
//     if (mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) == -1) {
//     perror("mount propagation");
//     return 1;
//     }
//     struct container_args *args = arg;
//     if (sethostname("kestrel-container",
//                     sizeof("kestrel-container") - 1) == -1) {
//         perror("sethostname");
//         return 1;
//     }

//     if (chroot("/home/arindam_at-unix/projects/kestrel/rootfs") == -1) {
//     perror("chroot");
//     return 1;
//     }

//     if (chdir("/") == -1) {
//         perror("chdir");
//         return 1;
//     }

//     if (mount("proc", "/proc", "proc",
//             MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL) == -1) {
//         perror("mount proc");
//         return 1;
//     }

//     execvp(args->command[0], args->command);
//     perror("execvp");
//     return 1;
// }

// int main(int argc, char *argv[])
// {
//     if (argc < 3 || strcmp(argv[1], "run") != 0) {
//         printf("Usage: kestrel run <command> [args...]\n");
//         return 1;
//     }
//     printf("KESTREL: Creating isolated process...\n");
//     fflush(stdout);
//     char *stack = malloc(STACK_SIZE);
//     if (stack == NULL) {
//         perror("malloc");
//         return 1;
//     }
//     struct container_args args = {
//         .command = &argv[2]
//     };
//     pid_t pid = clone(          // clone() creates a child process, like fork(), 
//         container_main,         // but it lets us choose which kernel resources the child shares with its parent.
//         stack + STACK_SIZE,
//         CLONE_NEWUTS | CLONE_NEWPID | CLONE_NEWNS | SIGCHLD, 
//         &args                         // CLONE_NEWUTS <- It tells Linux to give the child a new UTS namespace.
//                                       // CLONE_NEWPID <- This tells Linux to create the child in a new PID namespace.
//     );                                // CLONE_NEWNS <- 
//     if (pid == -1) {
//         perror("clone");        
//         free(stack);            
//         return 1;
//     }
//     int status;
//     if (waitpid(pid, &status, 0) == -1) {
//         perror("waitpid");
//         free(stack);
//         return 1;
//     }
//     free(stack);
//     printf("KESTREL: Process finished.\n");
//     if (WIFEXITED(status)) {
//         return WEXITSTATUS(status);

//     }
//     return 1;
// }

// ----------------------------------------------------------------------------------------------

#define _GNU_SOURCE

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sched.h>
#include <signal.h>
#include <sys/wait.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <errno.h>
#include <limits.h>

#define STACK_SIZE (1024 * 1024)
#define ROOTFS "/home/arindam_at-unix/projects/kestrel/rootfs"
#define CGROUP_BASE "/sys/fs/cgroup"

struct container_args {
    char **command;
    int gate_fd;
    char *rootfs;
    char *overlay_dir;
};

/* PID of the container's init process, used by the signal handler */
static volatile pid_t child_pid = -1;

/* On SIGTERM or SIGINT, kill the container. SIGKILL is used because
   PID 1 inside a PID namespace ignores signals it has no handler for. */
static void forward_kill(int sig) {
    (void)sig;
    if (child_pid > 0)
        kill(child_pid, SIGKILL);
}

/* Write to a cgroup control file */
int write_file(const char *path, const char *value) {
    int fd = open(path, O_WRONLY);
    if (fd == -1) {
        perror(path);
        return -1;
    }
    size_t len = strlen(value);
    ssize_t written = write(fd, value, len);
    close(fd);
    if (written != (ssize_t)len) {
        perror("write");
        return -1;
    }
    return 0;
}

/* Parse memory values: 128M, 1G, 512K */
unsigned long long parse_memory(const char *value) {
    char *end;
    errno = 0;
    unsigned long long size = strtoull(value, &end, 10);
    if (errno || size == 0 || end == value)
        return 0;
    unsigned long long multiplier = 1;

    if (*end == 'K' || *end == 'k')
        multiplier = 1024ULL;
    else if (*end == 'M' || *end == 'm')
        multiplier = 1024ULL * 1024ULL;
    else if (*end == 'G' || *end == 'g')
        multiplier = 1024ULL * 1024ULL * 1024ULL;
    else if (*end != '\0')
        return 0;
    if (*end != '\0' && *(end + 1) != '\0')
        return 0;
    if (size > ULLONG_MAX / multiplier)
        return 0;
    return size * multiplier;
}

/* Configure resource limits */
int setup_cgroup(
    const char *path,
    unsigned long long memory,
    int cpu,
    int pids
) {
    char file[256];
    char value[64];
    if (mkdir(path, 0755) == -1) {
        perror("mkdir cgroup");
        return -1;
    }

    /* Memory limit */
    snprintf(file, sizeof(file), "%s/memory.max", path);
    snprintf(value, sizeof(value), "%llu", memory);
    if (write_file(file, value) == -1)
        goto fail;

    /* Process limit */
    snprintf(file, sizeof(file), "%s/pids.max", path);
    snprintf(value, sizeof(value), "%d", pids);
    if (write_file(file, value) == -1)
        goto fail;

    /* CPU quota */
    snprintf(file, sizeof(file), "%s/cpu.max", path);
    snprintf(value, sizeof(value), "%d 100000", cpu * 1000);

    if (write_file(file, value) == -1)
        goto fail;
    return 0;
fail:
    rmdir(path);
    return -1;
}

/* Container process */
int container_main(void *arg) {
    struct container_args *args = arg;

    /* Wait for parent to attach us to cgroup */
    char token;
    if (read(args->gate_fd, &token, 1) != 1) {
        perror("container gate");
        return 1;
    }
    close(args->gate_fd);
    printf("KESTREL: Entering container...\n");

    /* Make mount propagation private */
    if (mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) == -1) {
        perror("mount private");
        return 1;
    }

    /* Isolate hostname */
    if (sethostname("kestrel-container", 17) == -1) {
        perror("sethostname");
        return 1;
    }

    /* Build an overlay root: image is read-only, writes go to overlay_dir */
    if (args->overlay_dir) {
        char upper[512], work[512], merged[512], opts[1536];
        snprintf(upper, sizeof(upper), "%s/upper", args->overlay_dir);
        snprintf(work, sizeof(work), "%s/work", args->overlay_dir);
        snprintf(merged, sizeof(merged), "%s/merged", args->overlay_dir);
        mkdir(upper, 0755);
        mkdir(work, 0755);
        mkdir(merged, 0755);
        snprintf(opts, sizeof(opts),
                 "lowerdir=%s,upperdir=%s,workdir=%s",
                 args->rootfs, upper, work);
        if (mount("overlay", merged, "overlay", 0, opts) == -1) {
            perror("mount overlay");
            return 1;
        }
        if (chroot(merged) == -1) {
            perror("chroot");
            return 1;
        }
    } else if (chroot(args->rootfs) == -1) {
        perror("chroot");
        return 1;
    }
    if (chdir("/") == -1) {
        perror("chdir");
        return 1;
    }

    /* Mount proc */
    if (mount("proc", "/proc", "proc",
              MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL) == -1) {
        perror("mount proc");
        return 1;
    }
    printf("KESTREL: Executing command...\n");
    fflush(stdout);
    execvp(args->command[0], args->command);
    perror("execvp");
    return 1;
}

/* Main runtime */
int main(int argc, char *argv[]) {
    if (argc < 3 || strcmp(argv[1], "run") != 0) {
        fprintf(stderr,
            "Usage: kestrel run [--memory SIZE] [--cpu PERCENT] [--pids COUNT] [--network host] <command>\n");
        return 1;
    }

    /* Default limits */
    unsigned long long memory_limit = 128ULL * 1024 * 1024;
    int cpu_limit = 50;
    int pids_limit = 32;
    int command_index = 2;
    int host_network = 0;
    char *rootfs = ROOTFS;
    char *overlay_dir = NULL;

    /* Parse command-line options */
    while (command_index < argc) {
        if (strcmp(argv[command_index], "--") == 0) {
            command_index++;
            break;
        }

        if (strcmp(argv[command_index], "--memory") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing memory value\n");
                return 1;
            }
            memory_limit = parse_memory(argv[command_index]);
            if (memory_limit == 0) {
                fprintf(stderr, "Invalid memory limit\n");
                return 1;
            }
        }

        else if (strcmp(argv[command_index], "--cpu") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing CPU value\n");
                return 1;
            }
            char *end;
            long value = strtol(argv[command_index], &end, 10);
            if (*end != '\0' || value < 1 || value > 1000) {
                fprintf(stderr, "CPU must be between 1 and 1000\n");
                return 1;
            }
            cpu_limit = (int)value;
        }

        else if (strcmp(argv[command_index], "--pids") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing PID value\n");
                return 1;
            }
            char *end;
            long value = strtol(argv[command_index], &end, 10);
            if (*end != '\0' || value < 1 || value > INT_MAX) {
                fprintf(stderr, "Invalid PID limit\n");
                return 1;
            }
            pids_limit = (int)value;
        }
        else if (strcmp(argv[command_index], "--network") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing network mode\n");
                return 1;
            }

            if (strcmp(argv[command_index], "host") == 0) {
                host_network = 1;
            } else {
                fprintf(stderr, "Supported network mode: host\n");
                return 1;
            }
        }
        else if (strcmp(argv[command_index], "--overlay") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing overlay path\n");
                return 1;
            }
            overlay_dir = argv[command_index];
        }
        else if (strcmp(argv[command_index], "--rootfs") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing rootfs path\n");
                return 1;
            }
            rootfs = argv[command_index];
        }
        else {
            break;
        }
        command_index++;
    }
    if (command_index >= argc) {
        fprintf(stderr, "No command specified\n");
        return 1;
    }

    /* Create unique cgroup path */
    char cgroup_path[256];
    snprintf(cgroup_path, sizeof(cgroup_path),
             CGROUP_BASE "/kestrel-%d", getpid());
    printf("KESTREL: Creating resource limits...\n");
    if (setup_cgroup(
            cgroup_path,
            memory_limit,
            cpu_limit,
            pids_limit
        ) == -1) {
        return 1;
    }

    /* Create synchronization pipe */
    int gate[2];
    if (pipe(gate) == -1) {
        perror("pipe");
        rmdir(cgroup_path);
        return 1;
    }
    struct container_args args = {
        .command = &argv[command_index],
        .gate_fd = gate[0],
        .rootfs = rootfs,
        .overlay_dir = overlay_dir
    };

    /* Allocate child stack */
    char *stack = malloc(STACK_SIZE);
    if (!stack) {
        perror("malloc");
        close(gate[0]);
        close(gate[1]);
        rmdir(cgroup_path);
        return 1;
    }

    /* Stop handler: SIGTERM/SIGINT from the backend or Ctrl+C kill the container */
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = forward_kill;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    printf("KESTREL: Starting container...\n");
    fflush(stdout);

    /* Create namespaces */
    pid_t pid = clone(
        container_main,
        stack + STACK_SIZE,
        CLONE_NEWUTS | CLONE_NEWPID | CLONE_NEWNS |
        (host_network ? 0 : CLONE_NEWNET) | SIGCHLD,
        &args
    );
    if (pid == -1) {
        perror("clone");
        free(stack);
        close(gate[0]);
        close(gate[1]);
        rmdir(cgroup_path);
        return 1;
    }
    child_pid = pid;
    close(gate[0]);

    /* Attach child to cgroup */
    char cgroup_file[512];
    char pid_string[32];
    snprintf(cgroup_file, sizeof(cgroup_file),
             "%s/cgroup.procs", cgroup_path);
    snprintf(pid_string, sizeof(pid_string), "%d", pid);

    if (write_file(cgroup_file, pid_string) == -1) {
        kill(pid, SIGKILL);
        waitpid(pid, NULL, 0);
        close(gate[1]);
        free(stack);
        rmdir(cgroup_path);
        return 1;
    }
    printf("KESTREL: Resource limits applied!\n");
    printf("  Memory: %llu bytes\n", memory_limit);
    printf("  CPU:    %d%%\n", cpu_limit);
    printf("  PIDs:   %d\n", pids_limit);

    /* Release child */
    char token = '1';
    if (write(gate[1], &token, 1) != 1) {
        perror("release container");
        kill(pid, SIGKILL);
    }
    close(gate[1]);

    /* Wait for container. Retry if a signal interrupts waitpid. */
    int status = 0;
    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) {
            perror("waitpid");
            status = 1;
            break;
        }
    }

    /* Cleanup: the container is dead now, so its cgroup can be removed */
    child_pid = -1;
    printf("KESTREL: Cleaning up...\n");
    rmdir(cgroup_path);
    free(stack);
    printf("KESTREL: Container finished.\n");
    if (WIFEXITED(status))
        return WEXITSTATUS(status);
    return 1;
}