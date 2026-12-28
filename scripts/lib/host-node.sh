# End path output with a slash so command substitution cannot strip real trailing newlines.
physical_dir() {
  cd -P -- "$1" && printf '%s/' "$PWD"
}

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
    physical_dir "${resolved:-/}"
  else
    printf '%s/' "$resolved"
  fi
}

host_bin() {
  local bin="$1" root
  shift
  [[ $bin == /* && $bin != *:* && $bin != */node_modules/.bin ]] || return 1
  for root in "$@"; do
    [[ $bin/ != "${root%/}/"* ]] || return 1
  done
}

# Use Bash builtins until all known exercise roots are off PATH.
run_host_node() {
  local workspace checkout link search="${PATH-}:" bin safe=
  local state=~/.skills-docker-devcontainer record root
  local -a excluded
  checkout=$(physical_dir .)
  checkout=${checkout%/}
  workspace=$(bootstrap_workspace "${1:-workspaces}" "$checkout")
  workspace=${workspace%/}
  excluded=("$workspace")
  if [[ -z $1 && -d $workspace ]]; then
    # Before Node parses the slug, cover aliases at both owner and repo level, including dot repos.
    for link in "$workspace"/* "$workspace"/*/* "$workspace"/*/.*; do
      [[ -L $link && -d $link ]] || continue
      root=$(physical_dir "$link")
      excluded+=("${root%/}")
    done
  fi
  shift
  # Git markers can add exclusions for other checkouts, never narrow a registered root.
  while [[ -n $checkout ]]; do
    if [[ -e $checkout/.git ]]; then excluded+=("$checkout"); fi
    checkout=${checkout%/*}
  done
  if [[ -e $state || -L $state ]]; then
    if [[ ! -d $state || -L $state || ! -O $state || ! -r $state || ! -x $state ]]; then
      echo "Cannot read the private state directory: $state" >&2
      return 1
    fi
    for record in "$state"/workspace-*.root; do
      [[ -e $record || -L $record ]] || continue
      if [[ ! -f $record || -L $record || ! -O $record ]] ||
        ! IFS= read -r -d '' root < "$record" || [[ $root != /* ]]; then
        echo "Cannot read the private workspace record: $record" >&2
        return 1
      fi
      excluded+=("$root")
    done
  fi
  while [[ -n $search ]]; do
    bin=${search%%:*}
    search=${search#*:}
    host_bin "$bin" "${excluded[@]}" || continue
    [[ -d $bin && -x $bin ]] || continue
    bin=$(physical_dir "$bin")
    bin=${bin%/}
    host_bin "$bin" "${excluded[@]}" || continue
    safe=${safe:+$safe:}$bin
  done
  export PATH=$safe
  if [[ -z $safe ]] || ! command -v node >/dev/null 2>&1; then
    echo "Missing Node.js (20+) outside the exercise workspace. Install https://nodejs.org/ and retry." >&2
    return 1
  fi
  # The shebang suppresses startup files only for this shell, not for child tools.
  unset BASH_ENV ENV NODE_OPTIONS NODE_PATH
  exec node "$@"
}
