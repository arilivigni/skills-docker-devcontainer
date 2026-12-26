# Match Node's lexical path.resolve before following symlinks. New destinations
# are fine, but never skip an unresolved directory on the way through "..".
bootstrap_workspace() {
  local rest="$1/" resolved= part
  if [[ $rest != /* ]]; then resolved=$2; fi
  while [[ -n $rest ]]; do
    part=${rest%%/*}
    rest=${rest#*/}
    case $part in
      ''|.) continue ;;
      ..)
        if [[ ! -d ${resolved:-/} ]]; then
          echo "Cannot resolve --dir through a missing parent. Use a normalized path." >&2
          return 1
        fi
        resolved=${resolved%/*} ;;
      *) resolved=${resolved%/}/$part ;;
    esac
  done
  if [[ -d ${resolved:-/} ]]; then
    cd -P -- "${resolved:-/}" && pwd -P
  else
    printf '%s' "$resolved"
  fi
}

host_bin() {
  local bin="$1" workspace="$2" checkout="$3"
  [[ $bin == /* && $bin != *:* && $bin != */node_modules/.bin &&
    $bin/ != "${workspace%/}/"* && ( -z $checkout || $bin/ != "${checkout%/}/"* ) ]]
}

# Use Bash builtins until both the destination and the caller's checkout are off PATH.
run_host_node() {
  local workspace checkout search="${PATH-}:" bin safe=
  checkout=$(pwd -P)
  workspace=$(bootstrap_workspace "$1" "$checkout")
  shift
  while [[ -n $checkout && ! -e $checkout/.git ]]; do
    checkout=${checkout%/*}
  done
  while [[ -n $search ]]; do
    bin=${search%%:*}
    search=${search#*:}
    host_bin "$bin" "$workspace" "$checkout" || continue
    [[ -d $bin && -x $bin ]] || continue
    bin=$(cd -P -- "$bin" && pwd -P)
    host_bin "$bin" "$workspace" "$checkout" || continue
    safe=${safe:+$safe:}$bin
  done
  export PATH=$safe
  if [[ -z $safe ]] || ! command -v node >/dev/null 2>&1; then
    echo "Missing Node.js (20+) outside the exercise workspace. Install https://nodejs.org/ and retry." >&2
    return 1
  fi
  exec node "$@"
}
