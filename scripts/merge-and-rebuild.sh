#!/usr/bin/env bash
# Merge a pull request into main (optional), bring this checkout up to the
# latest main, and rebuild the dev app, so restarting the app shows the change.
#
#   scripts/merge-and-rebuild.sh 181          merge PR #181, then update and rebuild
#   scripts/merge-and-rebuild.sh 181 --wait   wait for its CI to finish first
#   scripts/merge-and-rebuild.sh              only update to the latest main and rebuild
#
# Options:
#   --wait     wait until all of CI has finished, including the builds that only
#              start once Lint passes, then merge if it passed. A PR whose CI
#              hasn't started yet gets 2 minutes for it to start. A run that a
#              newer run for the same commit cancelled (adding the full-build
#              label does that) doesn't count; the newer run does.
#   --yes, -y  don't ask before merging. It still stops if CI failed, is still
#              running or can't be read, and asks when the PR has no CI at all
#              (a PR that only changes *.md or docs/ gets none).
#   --clean    clear every plugin's build cache (slower; use if the app looks stale)
#
# The dev build watcher (yarn watch) is restarted in the background and keeps
# rebuilding on every code change. Its log is /tmp/tlink-watch.log.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
REPO="${TLINK_REPO:-$(git remote get-url origin | sed -E 's#^.*[:/]([^/]+/[^/]+)$#\1#; s#\.git$##')}"
LOG="${TLINK_WATCH_LOG:-/tmp/tlink-watch.log}"

PR="" WAIT=0 YES=0 CLEAN=0
for arg in "$@"; do
    case "$arg" in
        --wait) WAIT=1 ;;
        --yes|-y) YES=1 ;;
        --clean) CLEAN=1 ;;
        -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
        ''|*[!0-9]*) echo "Unknown argument: $arg (see --help)" >&2; exit 2 ;;
        *) PR="$arg" ;;
    esac
done

say ()     { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail ()    { printf '\033[31mStopped:\033[0m %s\n' "$*" >&2; exit 1; }
# Right after a merge another tool watching the repository (an editor, the
# desktop app's PR view) may fetch at the same moment, and git refuses with
# "cannot lock ref 'refs/remotes/origin/main'"; a network hiccup fails the
# same way. Try a few times before giving up.
fetch_main () {
    local attempt
    for attempt in 1 2 3 4 5; do
        git fetch -q origin main && return 0
        [ "$attempt" = 5 ] || sleep 3
    done
    return 1
}
confirm () { [ "$YES" = 1 ] && return 0; read -r -p "$1 [y/N] " answer; [ "$answer" = y ] || [ "$answer" = Y ]; }

# --- Preconditions -----------------------------------------------------------
checkout_ready () {  # on main with nothing uncommitted; $1 (optional) says what to do after fixing it
    local branch
    branch="$(git symbolic-ref --short -q HEAD || true)"
    [ "$branch" = main ] || fail "this checkout is on '${branch:-a detached commit}', not main. Switch with: git switch main${1:+, then $1}"
    git diff --quiet && git diff --cached --quiet \
        || fail "this checkout has uncommitted changes (see git status). Commit or discard them first${1:+, then $1}."
}

# --- 1. Merge the pull request ----------------------------------------------
# CI is read in two ways: the PR's checks, and the workflow runs for its head
# commit. A job that waits for another (the builds need Lint) has no check
# until it starts, so the checks alone can look finished while the builds are
# still to come; a workflow run stays in progress until all its jobs are done.
try_read_ci () {  # sets CHECKS ("bucket<TAB>name") and RUNS ("status<TAB>conclusion<TAB>workflow<TAB>run id<TAB>workflow id<TAB>started"); returns 1 with WHY if GitHub can't tell
    local out err checks
    err="$(mktemp)"
    # The "ok" line shows the read worked: gh's exit code can't tell a network
    # error from failed or still-running checks.
    out="$(gh pr checks "$PR" -R "$REPO" --json name,bucket,link -q '"ok", (.[] | "\(.bucket)\t\(.name)\t\(.link)")' 2>"$err" || true)"
    WHY="$(cat "$err")"
    if [ "$(head -n 1 <<< "$out")" = ok ]; then
        checks="$(tail -n +2 <<< "$out")"
    elif grep -q '^no checks reported' <<< "$WHY"; then
        checks=""
    else
        rm -f "$err"
        return 1
    fi
    # A run that hasn't started yet may have no start time: use when it was created.
    out="$(gh run list -R "$REPO" --commit "$sha" -L 100 \
        --json status,conclusion,workflowName,databaseId,workflowDatabaseId,startedAt,createdAt \
        -q '"ok", (.[] | "\(.status)\t\(.conclusion)\t\(.workflowName)\t\(.databaseId)\t\(.workflowDatabaseId)\t\(
            if (.startedAt // "") < "1970" then .createdAt else .startedAt end)")' 2>"$err" || true)"
    WHY="$(cat "$err")"
    rm -f "$err"
    [ "$(head -n 1 <<< "$out")" = ok ] || return 1
    CHECKS="$checks"
    RUNS="$(tail -n +2 <<< "$out")"
    drop_superseded
}
drop_superseded () {  # removes cancelled runs that a later run replaced from RUNS, and their cancelled checks from CHECKS
    # Adding the full-build label to an open PR starts a new run for the same
    # commit, and the workflow's concurrency group cancels the one already
    # running. GitHub keeps listing that cancelled run and its checks. A
    # cancelled run counts as replaced when the same workflow has a run for the
    # commit that started after it and didn't end cancelled: that run decides,
    # whether it passed, failed or is still running. A cancelled run that no
    # later run replaced still stops the merge.
    local replaced
    replaced=" $([ -z "$RUNS" ] || awk -F'\t' '
        { status[NR] = $1; conclusion[NR] = $2; id[NR] = $4; workflow[NR] = $5; started[NR] = $6 }
        END {
            for (i = 1; i <= NR; i++) {
                if (status[i] != "completed" || conclusion[i] != "cancelled") continue
                for (j = 1; j <= NR; j++) {
                    if (workflow[j] != workflow[i] || (status[j] == "completed" && conclusion[j] == "cancelled")) continue
                    # Start times have whole seconds: within the same second the newer run has the higher id.
                    if (started[j] > started[i] || (started[j] == started[i] && id[j] + 0 > id[i] + 0)) { print id[i]; break }
                }
            }
        }' <<< "$RUNS" | tr '\n' ' ')"
    [ -z "$RUNS" ] || RUNS="$(awk -F'\t' -v replaced="$replaced" 'index(replaced, " " $4 " ") == 0' <<< "$RUNS")"
    # A check links to its job, .../actions/runs/<run id>/job/<job id>; drop the link afterwards.
    [ -z "$CHECKS" ] || CHECKS="$(awk -F'\t' -v replaced="$replaced" '
        { run = ""; if (match($3, /\/actions\/runs\/[0-9]+/)) run = substr($3, RSTART + 14, RLENGTH - 14) }
        !($1 == "cancel" && run != "" && index(replaced, " " run " ")) { print $1 "\t" $2 }' <<< "$CHECKS")"
}
read_ci () {  # try_read_ci, but stop when GitHub can't tell
    try_read_ci || fail "couldn't read the CI of PR #$PR, so it isn't merged${WHY:+:
$(sed 's/^/    /' <<< "$WHY")}"
}
checks_in () {  # names of the PR's checks in a state: pass, fail, pending, skipping, cancel
    [ -z "$CHECKS" ] || awk -F'\t' -v bucket="$1" '$1 == bucket { print $2 }' <<< "$CHECKS"
}
runs_running () {  # workflows with a run for the PR's head commit that hasn't finished
    [ -z "$RUNS" ] || awk -F'\t' '$1 != "completed" { print $3 }' <<< "$RUNS"
}
ci_not_passed () {  # failed or cancelled checks, and finished workflow runs that didn't succeed
    checks_in fail
    checks_in cancel | sed 's/$/ (cancelled)/'
    [ -z "$RUNS" ] || awk -F'\t' '$1 == "completed" && $2 != "success" && $2 != "skipped" && $2 != "neutral" {
        print $3 " (workflow run: " $2 ")" }' <<< "$RUNS"
}
ci_state () {  # "<pending checks> check(s), <unfinished runs> workflow run(s)"
    echo "$(checks_in pending | grep -c . || true) check(s) and $(runs_running | grep -c . || true) workflow run(s)"
}
wait_for_ci () {  # until nothing runs and nothing failed; a PR without CI gets 2 minutes for it to start
    local poll="${TLINK_CI_POLL:-30}" started=$SECONDS misses=0 polls=0 now shown=""
    while [ -z "$(ci_not_passed)" ]; do
        if [ -n "$(checks_in pending)$(runs_running)" ]; then
            now="$(ci_state)"
            if [ -z "$shown" ]; then
                say "Waiting for CI to finish, including jobs that only start after others (Ctrl-C stops waiting; nothing is merged yet)..."
            fi
            [ "$now" = "$shown" ] || printf '    %s  still running: %s\n' "$(date +%H:%M)" "$now"
            shown="$now"
        elif [ -z "$CHECKS$RUNS" ] && [ "$polls" -lt $((120 / poll)) ]; then
            [ "$polls" -gt 0 ] || say "PR #$PR has no CI yet. Giving it 2 minutes to start (a PR that only changes *.md or docs/ never gets any)..."
        else
            return 0
        fi
        [ $((SECONDS - started)) -lt 5400 ] || fail "CI on PR #$PR has been running for 90 minutes, so it isn't merged. Check it on GitHub."
        sleep "$poll"
        polls=$((polls + 1))
        if try_read_ci; then
            misses=0
        else
            # A short network or GitHub hiccup shouldn't end a long wait.
            misses=$((misses + 1))
            [ $((misses * poll)) -lt 300 ] || fail "couldn't read the CI of PR #$PR for 5 minutes, so it isn't merged${WHY:+:
$(sed 's/^/    /' <<< "$WHY")}"
        fi
    done
}

# Sourced, the script only defines the functions above, so its CI reading can
# be tried on any PR without merging anything:
#   bash -c 'source scripts/merge-and-rebuild.sh; PR=249 sha=<head commit>; read_ci; ci_not_passed'
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0
checkout_ready

if [ -n "$PR" ]; then
    command -v gh >/dev/null || fail "merging needs the GitHub CLI: brew install gh"
    info="$(gh pr view "$PR" -R "$REPO" --json state,baseRefName,headRefOid,title \
        -q '[.state, .baseRefName, .headRefOid, .title] | @tsv')" || fail "couldn't read PR #$PR on $REPO."
    IFS=$'\t' read -r state base sha title <<< "$info"

    if [ "$state" = MERGED ]; then
        say "PR #$PR is already merged: $title"
    elif [ "$state" != OPEN ]; then
        fail "PR #$PR is $state, not open."
    else
        [ "$base" = main ] || fail "PR #$PR targets '$base', not main."
        say "PR #$PR: $title"

        read_ci
        [ "$WAIT" = 0 ] || wait_for_ci
        notpassed="$(ci_not_passed)"
        [ -z "$notpassed" ] || fail "CI didn't pass on PR #$PR, not merging:
$(sed 's/^/    /' <<< "$notpassed")"
        if [ -n "$(checks_in pending)$(runs_running)" ]; then
            # Never merge with CI still running unless the user says so, and
            # never let --yes answer that question.
            [ "$WAIT" = 0 ] || fail "CI on #$PR was still running when the wait ended ($(ci_state)), so it isn't merged. Run the same command again."
            [ "$YES" = 0 ] || fail "CI on #$PR is still running ($(ci_state)), and --yes doesn't merge before CI finishes. Add --wait to merge once CI passes."
            confirm "CI on #$PR is still running ($(ci_state)). Merge without waiting?" \
                || fail "not merged. Run again with --wait to merge once CI passes."
        fi
        if [ -z "$CHECKS$RUNS" ]; then
            # Only *.md / docs/ changes get no CI, but so does a PR whose CI hasn't started yet.
            [ "$YES" = 0 ] || fail "GitHub reports no CI on PR #$PR, and --yes doesn't merge without it. Run without --yes to decide."
            confirm "GitHub reports no CI on PR #$PR (normal when it only changes *.md or docs/). Merge anyway?" \
                || fail "not merged."
        fi

        mergeable=UNKNOWN
        for _ in $(seq 1 30); do
            mergeable="$(gh pr view "$PR" -R "$REPO" --json mergeable -q .mergeable)"
            [ "$mergeable" != UNKNOWN ] && break
            sleep 2
        done
        [ "$mergeable" = MERGEABLE ] || fail "GitHub says PR #$PR can't be merged ($mergeable). Resolve conflicts first."

        confirm "Merge PR #$PR into main?" || fail "not merged."
        # --match-head-commit: refuse if someone pushed to the PR after we checked it.
        gh pr merge "$PR" -R "$REPO" --merge --match-head-commit "$sha" >/dev/null \
            || fail "GitHub refused the merge (see the message above)."
        for _ in $(seq 1 15); do
            [ "$(gh pr view "$PR" -R "$REPO" --json state -q .state)" = MERGED ] && break
            sleep 2
        done
        say "Merged PR #$PR."
    fi
fi

# --- 2. Update this checkout -------------------------------------------------
# Waiting for CI can take a while, and another terminal or tool may have
# switched this checkout to another branch meanwhile: check again.
[ -z "$PR" ] || checkout_ready "run this script again without the PR number (PR #$PR is already merged)"
before="$(git rev-parse HEAD)"
fetch_main || fail "git couldn't fetch main from GitHub (see its messages above).${PR:+ PR #$PR is merged already: run this script again without the PR number.}"
[ -z "$(git log --oneline origin/main..HEAD)" ] \
    || fail "your local main has commits that aren't on GitHub (git log origin/main..main), so it can't simply be updated."
# An untracked file that main now tracks with the same content (for example a
# copy of this script made before it was committed) would block the update.
git diff --name-only --diff-filter=A HEAD origin/main | while IFS= read -r file; do
    if [ -f "$file" ] && ! git ls-files --error-unmatch "$file" >/dev/null 2>&1 \
        && git show "origin/main:$file" | cmp -s - "$file"; then
        rm -f "$file"
    fi
done
git merge --ff-only -q origin/main || fail "git couldn't update this checkout (see its message above)."
after="$(git rev-parse HEAD)"
changed="$(git diff --name-only "$before" "$after")"
if [ "$before" = "$after" ]; then
    say "Already at the latest main: $(git log --oneline -1)"
else
    say "Updated to $(git log --oneline -1) ($(grep -c . <<< "$changed") files changed)."
fi

if grep -qE '(^|/)yarn\.lock$' <<< "$changed"; then
    say "Dependencies changed, so they need installing before the build."
    confirm "Run yarn install now?" || fail "run 'yarn install', then this script again (without the PR number)."
    yarn install
fi

# --- 3. Rebuild --------------------------------------------------------------
watcher_pids () {  # this checkout's yarn-watch processes (cross-env and its webpack child)
    local pid cwd
    for pid in $(pgrep -f 'cross-env .*webpack --progress --color --watch' || true); do
        cwd="$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p')"
        [ "$cwd" = "$ROOT" ] || continue
        pgrep -P "$pid" || true
        echo "$pid"
    done
}

running="$(watcher_pids)"
if [ "$before" = "$after" ] && [ -n "$running" ] && [ "$CLEAN" = 0 ]; then
    say "Nothing new to build: the running watcher already has this code."
    echo "If the app still looks old, run this script with --clean."
    exit 0
fi

if [ -n "$running" ]; then
    say "Stopping the running build watcher..."
    # shellcheck disable=SC2086
    kill $running 2>/dev/null || true
    for _ in $(seq 1 15); do
        [ -z "$(watcher_pids)" ] && break
        sleep 1
    done
    left="$(watcher_pids)"
    # shellcheck disable=SC2086
    [ -z "$left" ] || kill -9 $left 2>/dev/null || true
fi

# Clear the build cache of each package that changed. A changed folder without
# its own cache (a shared library such as tlink-license-client) or a changed
# build config means everything gets rebuilt from scratch.
caches="$(ls -d tlink-*/node_modules/.webpack-cache 2>/dev/null || true)"
if [ "$CLEAN" = 0 ] && grep -qE '^(webpack[^/]*\.mjs|tsconfig[^/]*\.json|app/webpack)' <<< "$changed"; then
    CLEAN=1
fi
if [ "$CLEAN" = 0 ]; then
    for dir in $(grep -oE '^tlink-[^/]+' <<< "$changed" | sort -u); do
        if [ -d "$dir/node_modules/.webpack-cache" ]; then
            rm -rf "$dir/node_modules/.webpack-cache"
        elif [ -d "$dir/src" ]; then
            CLEAN=1
        fi
    done
fi
if [ "$CLEAN" = 1 ] && [ -n "$caches" ]; then
    say "Clearing every plugin's build cache (the first build takes longer)."
    # shellcheck disable=SC2086
    rm -rf $caches
fi

say "Rebuilding (usually about a minute)..."
: > "$LOG"
# Own session (setsid), so closing this terminal or pressing Ctrl-C doesn't stop it.
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die "exec: $!"' yarn watch > "$LOG" 2>&1 < /dev/null &
watch_pid=$!
started=$SECONDS
while :; do
    sleep 3
    if [ "$(grep -acE 'ERROR in|compiled with .*[0-9]+ error' "$LOG" || true)" -gt 0 ]; then
        grep -aE -A4 'ERROR in' "$LOG" | head -40 || true
        fail "the build has errors (full log: $LOG).
The watcher is still running and rebuilds as soon as the code is fixed."
    fi
    configs="$(grep -ac 'Using config' "$LOG" || true)"
    built="$(grep -ac 'compiled' "$LOG" || true)"
    [ "$configs" -gt 0 ] && [ "$built" -ge "$configs" ] && break
    kill -0 "$watch_pid" 2>/dev/null || { tail -20 "$LOG"; fail "the watcher stopped unexpectedly (full log: $LOG)."; }
    [ $((SECONDS - started)) -lt 900 ] || fail "the build is taking over 15 minutes; check $LOG."
done

say "Done: all $configs builds are up to date at $(git log --oneline -1)."
echo
echo "    Restart the app now (quit it fully, then start it again) to see the changes."
echo
echo "The watcher keeps running in the background and rebuilds whenever the code changes."
echo "Log: $LOG    Stop it: pkill -f 'cross-env .*webpack --progress --color --watch'"
