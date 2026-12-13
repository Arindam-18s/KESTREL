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
#define BRIDGE "kbr0"
#define GATEWAY "10.200.0.1"

struct container_args {
    char **command;
    int gate_fd;
    char *rootfs;
    char *overlay_dir;
    char *bind_src;
};

/* PID of the container's init process, used by the signal handler */
static volatile pid_t child_pid = -1;

/* SIGTERM or SIGINT kills the container. PID 1 in a PID namespace ignores
   signals without a handler, so we use SIGKILL. */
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

/* Run a shell command, reporting failures */
static int run_cmd(const char *cmd) {
    int status = system(cmd);
    if (status == -1 || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        fprintf(stderr, "network step failed: %s\n", cmd);
        return -1;
    }
    return 0;
}

/* Remove the host end of a veth pair. Deleting it also removes the peer. */
static void net_down(const char *host_veth) {
    char cmd[128];
    snprintf(cmd, sizeof(cmd), "ip link del %s 2>/dev/null", host_veth);
    (void)system(cmd);
}

/* Create a veth pair. The host end joins the bridge. The peer goes into the
   container's network namespace as eth0 with the given IP. */
static int net_up(pid_t pid, const char *ip, char *host_veth, size_t size) {
    char peer[32];
    char cmd[512];
    int p = (int)pid;

    snprintf(host_veth, size, "hv%d", p);
    snprintf(peer, sizeof(peer), "pv%d", p);

    net_down(host_veth);

    snprintf(cmd, sizeof(cmd), "ip link add %s type veth peer name %s", host_veth, peer);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "ip link set %s master %s", host_veth, BRIDGE);
    if (run_cmd(cmd) == -1) return -1;

    /* Isolated bridge port: this container can reach the host and the
       internet, but not the other containers on kbr0 */
    snprintf(cmd, sizeof(cmd), "bridge link set dev %s isolated on", host_veth);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "ip link set %s up", host_veth);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "ip link set %s netns %d", peer, p);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "nsenter -t %d -n ip link set %s name eth0", p, peer);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "nsenter -t %d -n ip addr add %s/24 dev eth0", p, ip);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "nsenter -t %d -n ip link set eth0 up", p);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "nsenter -t %d -n ip link set lo up", p);
    if (run_cmd(cmd) == -1) return -1;

    snprintf(cmd, sizeof(cmd), "nsenter -t %d -n ip route add default via %s", p, GATEWAY);
    if (run_cmd(cmd) == -1) return -1;

    return 0;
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

    snprintf(file, sizeof(file), "%s/memory.max", path);
    snprintf(value, sizeof(value), "%llu", memory);
    if (write_file(file, value) == -1)
        goto fail;

    snprintf(file, sizeof(file), "%s/pids.max", path);
    snprintf(value, sizeof(value), "%d", pids);
    if (write_file(file, value) == -1)
        goto fail;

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

    /* Wait until the parent has attached us to the cgroup and network */
    char token;
    if (read(args->gate_fd, &token, 1) != 1) {
        perror("container gate");
        return 1;
    }
    close(args->gate_fd);
    printf("KESTREL: Entering container...\n");

    if (mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) == -1) {
        perror("mount private");
        return 1;
    }

    if (sethostname("kestrel-container", 17) == -1) {
        perror("sethostname");
        return 1;
    }

    if (args->overlay_dir) {
        /* Build an overlay root: the image is read-only, writes go to overlay_dir */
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
        if (args->bind_src) {
            char target[600];
            snprintf(target, sizeof(target), "%s/work", merged);
            mkdir(target, 0755);
            if (mount(args->bind_src, target, NULL, MS_BIND, NULL) == -1) {
                perror("bind workspace");
                return 1;
            }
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
            "Usage: kestrel run [--memory SIZE] [--cpu PERCENT] [--pids COUNT] [--ip 10.200.0.X] [--network host] [--rootfs DIR] [--overlay DIR] <command>\n");
        return 1;
    }

    unsigned long long memory_limit = 128ULL * 1024 * 1024;
    int cpu_limit = 50;
    int pids_limit = 32;
    int command_index = 2;
    int host_network = 0;
    char *rootfs = ROOTFS;
    char *overlay_dir = NULL;
    char *bind_src = NULL;
    char *container_ip = NULL;
    char host_veth[32] = "";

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

        else if (strcmp(argv[command_index], "--ip") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing IP address\n");
                return 1;
            }
            if (strncmp(argv[command_index], "10.200.0.", 9) != 0) {
                fprintf(stderr, "IP must be inside 10.200.0.0/24\n");
                return 1;
            }
            container_ip = argv[command_index];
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

        else if (strcmp(argv[command_index], "--rootfs") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing rootfs path\n");
                return 1;
            }
            rootfs = argv[command_index];
        }

        else if (strcmp(argv[command_index], "--bind") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing bind path\n");
                return 1;
            }
            bind_src = argv[command_index];
        }
        else if (strcmp(argv[command_index], "--overlay") == 0) {
            if (++command_index >= argc) {
                fprintf(stderr, "Missing overlay path\n");
                return 1;
            }
            overlay_dir = argv[command_index];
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

    /* Host networking means no separate network namespace, so no veth */
    if (host_network)
        container_ip = NULL;

    char cgroup_path[256];
    snprintf(cgroup_path, sizeof(cgroup_path),
             CGROUP_BASE "/kestrel-%d", getpid());
    printf("KESTREL: Creating resource limits...\n");
    if (setup_cgroup(cgroup_path, memory_limit, cpu_limit, pids_limit) == -1) {
        return 1;
    }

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
        .overlay_dir = overlay_dir,
        .bind_src = bind_src
    };

    char *stack = malloc(STACK_SIZE);
    if (!stack) {
        perror("malloc");
        close(gate[0]);
        close(gate[1]);
        rmdir(cgroup_path);
        return 1;
    }

    /* Stop handler: SIGTERM and SIGINT kill the container */
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = forward_kill;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    printf("KESTREL: Starting container...\n");
    fflush(stdout);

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

    if (container_ip) {
        if (net_up(pid, container_ip, host_veth, sizeof(host_veth)) == -1) {
            net_down(host_veth);
            kill(pid, SIGKILL);
            waitpid(pid, NULL, 0);
            close(gate[1]);
            free(stack);
            rmdir(cgroup_path);
            return 1;
        }
        printf("KESTREL: Network ready: %s on %s\n", container_ip, host_veth);
    }

    printf("KESTREL: Resource limits applied!\n");
    printf("  Memory: %llu bytes\n", memory_limit);
    printf("  CPU:    %d%%\n", cpu_limit);
    printf("  PIDs:   %d\n", pids_limit);

    /* Release the container */
    char token = '1';
    if (write(gate[1], &token, 1) != 1) {
        perror("release container");
        kill(pid, SIGKILL);
    }
    close(gate[1]);

    int status = 0;
    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) {
            perror("waitpid");
            status = 1;
            break;
        }
    }

    child_pid = -1;
    printf("KESTREL: Cleaning up...\n");
    if (container_ip)
        net_down(host_veth);
    rmdir(cgroup_path);
    free(stack);
    printf("KESTREL: Container finished.\n");

    if (WIFEXITED(status))
        return WEXITSTATUS(status);
    return 1;
}