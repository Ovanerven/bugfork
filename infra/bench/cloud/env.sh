# Points the harness at the benchmark's own Bugfork host on boxd:  . infra/bench/cloud/env.sh
# The tunnel has to be there: ssh -N -L 8791:127.0.0.1:8790 bench-host.boxd
export BENCH_HOST=bench-host.boxd BENCH_API=http://127.0.0.1:8791 BENCH_TOKEN_FILE=$HOME/bugfork-bench/token-boxd BENCH_CHECKED=$HOME/bugfork-bench/checked-boxd.json BENCH_KEEP=1 EXTRA_HOST=bench-build.boxd
