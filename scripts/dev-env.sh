# shellcheck shell=sh
# OpenDive development environment. SOURCE this file (bash or zsh):
#
#     source scripts/dev-env.sh
#
# - Always: adds ~/.cargo/bin to PATH and sets CARGO_TARGET_DIR to
#   ~/.cache/opendive/target (keeps heavy build output off the repo disk).
# - Only if the no-sudo sysroot exists (scripts/bootstrap-sysroot.sh):
#   exposes its binaries, pkg-config files, headers, libraries and libclang.
#   On a machine where the deps were installed with `sudo apt install …`
#   (see scripts/README.md) the sysroot part is simply skipped.
#
# Safe to source multiple times (guards against duplicate PATH entries).

_od_prepend() { # _od_prepend VAR value  -> VAR=value:$VAR (dedup)
  eval "_od_cur=\${$1:-}"
  case ":$_od_cur:" in *":$2:"*) ;; *)
    if [ -n "$_od_cur" ]; then eval "export $1=\"\$2:\$_od_cur\""; else eval "export $1=\"\$2\""; fi ;;
  esac
  unset _od_cur
}

[ -d "$HOME/.cargo/bin" ] && _od_prepend PATH "$HOME/.cargo/bin"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/opendive/target}"

OPENDIVE_SYSROOT="${OPENDIVE_SYSROOT:-$HOME/.local/share/opendive-sysroot}"
export OPENDIVE_SYSROOT

if [ -f "$OPENDIVE_SYSROOT/.opendive-packages" ]; then
  _od_s="$OPENDIVE_SYSROOT"
  _od_ma=x86_64-linux-gnu
  _od_lib="$_od_s/usr/lib/$_od_ma"

  _od_prepend PATH "$_od_s/usr/bin"
  # Runtime libs that are not installed on the host (e.g. libxdo3, libpkgconf,
  # Xvfb/openbox deps). Also used by ld as -rpath-link for transitive deps.
  _od_prepend LD_LIBRARY_PATH "$_od_lib"
  _od_prepend LIBRARY_PATH "$_od_lib"   # for crates that emit bare -l<name>
  _od_prepend CPATH "$_od_s/usr/include/$_od_ma"
  _od_prepend CPATH "$_od_s/usr/include"

  export PKG_CONFIG="$_od_s/usr/bin/pkgconf"
  _od_prepend PKG_CONFIG_PATH "$_od_s/usr/share/pkgconfig"
  _od_prepend PKG_CONFIG_PATH "$_od_lib/pkgconfig"
  # host .pc files (e.g. openssl) stay reachable through pkgconf's default
  # search path (/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/share/pkgconfig).

  # libclang for bindgen. Its resource headers (stddef.h…) live in the
  # sysroot, so pass them explicitly.
  for _od_llvm in "$_od_s"/usr/lib/llvm-*; do
    [ -d "$_od_llvm/lib" ] || continue
    export LIBCLANG_PATH="$_od_llvm/lib"
    for _od_res in "$_od_llvm"/lib/clang/*/include; do
      [ -d "$_od_res" ] && export BINDGEN_EXTRA_CLANG_ARGS="-isystem $_od_res -I$_od_s/usr/include -I$_od_s/usr/include/$_od_ma"
    done
  done
  export CMAKE="$_od_s/usr/bin/cmake"

  # Test tools (openbox config/themes, Xvfb) look in XDG dirs.
  export OPENDIVE_XDG_CONFIG_DIRS="$_od_s/etc/xdg"
  export OPENDIVE_XDG_DATA_DIRS="$_od_s/usr/share"

  unset _od_s _od_ma _od_lib _od_llvm _od_res
fi
unset -f _od_prepend 2>/dev/null || true
