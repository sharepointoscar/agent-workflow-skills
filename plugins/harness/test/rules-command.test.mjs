/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * Which `git` and `gh` commands a Bash command line would really run. A rule
 * can only refuse what it can find, and must not refuse what is only written
 * down: a banned command is found wherever it sits in the line, and the same
 * words inside a quoted string, a commit message, a comment or a here-document
 * are left alone.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { invocations, readCommands } from '../lib/rules/command.mjs'

/** Every git and gh command the line runs, each as `program argument argument…`. */
const runs = (line, cwd = '/work') => invocations(line, cwd).map((call) => [call.program, ...call.args.map((arg) => arg.text)].join(' '))

/** Where each of them runs: the directory, and whether it could be read off the line. */
const places = (line, cwd = '/work') => invocations(line, cwd).map((call) => [call.dir, call.dirRead])

test('a git command is found on its own, in a chain, on a later line and behind the words that wrap a command', () => {
  const lines = [
    'git add .',
    '  git   add   .  ',
    'git status && git add .',
    'git status; git add .',
    'git status\ngit add .',
    'git status || git add .',
    'git status | tail -1; git add .',
    'sleep 1 & git add .',
    'cd src && git add .',
    'rtk git add .',
    'rtk proxy git add .',
    'env A=b git add .',
    'env -i A=b C=d git add .',
    'env -u HOME git add .',
    'A=b git add .',
    'A=b C="d e" git add .',
    'command git add .',
    'exec git add .',
    'builtin command git add .',
    'time git add .',
    'time -p git add .',
    'nohup git add .',
    'noglob git add .',
    '/usr/bin/git add .',
    '"git" add .',
    "'git' 'add' '.'",
    'g\\it add .',
    'git add \\\n  .',
    'cd src && rtk env A=b git add .',
  ]
  for (const line of lines) assert.ok(runs(line).includes('git add .'), JSON.stringify(line))
})

test('a git command is found inside the shell constructs that run it', () => {
  const lines = [
    '(git add .)',
    '(cd src && git add .)',
    '{ git add .; }',
    'if git add .; then echo staged; fi',
    'if true; then git add .; fi',
    'for f in a b; do git add .; done',
    'while true; do git add .; break; done',
    '! git add .',
    'echo $(git add .)',
    'echo "$(git add .)"',
    'echo `git add .`',
    'echo "`git add .`"',
    'cat <(git add .)',
    'x=$(git add .) && echo "$x"',
    'bash -c "git add ."',
    "sh -c 'cd src && git add .'",
    'bash -lc "git add ."',
    'zsh -c "git add ."',
    'eval "git add ."',
    'eval git add .',
  ]
  for (const line of lines) assert.ok(runs(line).includes('git add .'), JSON.stringify(line))
})

test('what the shell redirects is not an argument, and what follows a redirection still is', () => {
  assert.deepEqual(runs('git add . 2>&1 | tail -5'), ['git add .'])
  assert.deepEqual(runs('git add . > /dev/null'), ['git add .'])
  assert.deepEqual(runs('git add . >out.txt 2>err.txt'), ['git add .'])
  assert.deepEqual(runs('git add . &> all.txt'), ['git add .'])
  assert.deepEqual(runs('git add > log.txt .'), ['git add .'])
  assert.deepEqual(runs('git commit -F - <<< "the message"'), ['git commit -F -'])
  assert.deepEqual(runs('git status 2>/dev/null; git add -A'), ['git status', 'git add -A'])
})

test('every command in a line is reported, in the order it would run, with the options git takes before its command set aside', () => {
  assert.deepEqual(runs('git add a.txt && git commit -m "add a" && gh pr merge 12 --squash'), ['git add a.txt', 'git commit -m add a', 'gh pr merge 12 --squash'])
  assert.deepEqual(runs('git -C sub -c user.name=x --no-pager add .'), ['git add .'])
  assert.deepEqual(runs('git --git-dir=/r/.git --work-tree /r commit -m x'), ['git commit -m x'])
  assert.deepEqual(runs('git'), ['git'])
  assert.deepEqual(runs('git --version'), ['git'])
  assert.equal(invocations('git -C sub add .', '/work')[0].subcommand, 'add')
  assert.equal(invocations('git --version', '/work')[0].subcommand, null)
  assert.equal(invocations('gh pr merge 12', '/work')[0].subcommand, null, 'only git has one command word; gh is read by the rule that cares')
})

test('a command that is only written down is not a command that runs', () => {
  const lines = [
    'echo "git add ."',
    'echo git add .',
    "echo 'run git add . to stage everything'",
    'printf "%s\\n" "git add -A"',
    'grep -rn "git add \\." docs/',
    'ls git add .',
    'man git add',
    'which git',
    'command -v git',
    'type git',
    '# git add .',
    'ls # git add .',
    "x='git add .'; echo \"$x\"",
    'echo "$(echo \'git add .\')"',
    "bash -c 'echo \"git add .\"'",
    'arr=(git add .)',
    'echo git; add .',
    'echo "unterminated git add .',
    "echo 'unterminated git add .",
    '',
    '   ',
  ]
  for (const line of lines) assert.deepEqual(runs(line), [], JSON.stringify(line))
})

test('a commit message that mentions a command or an issue number is one argument of the commit, nothing more', () => {
  assert.deepEqual(runs('git commit -m "git add . was the mistake, see #12"'), ['git commit -m git add . was the mistake, see #12'])
  assert.deepEqual(runs("git commit -m 'gh pr merge --squash is refused'"), ['git commit -m gh pr merge --squash is refused'])
  assert.deepEqual(runs("git commit -m $'it\\'s git add . again'"), ["git commit -m it's git add . again"])
  assert.deepEqual(runs('git log --grep="git add ."'), ['git log --grep=git add .'])

  // The way Claude Code writes a commit message: a here-document inside a command substitution inside double quotes.
  const heredocMessage = ['git commit -m "$(cat <<\'EOF\'', 'fix: stage by path', '', "git add . is refused (don't use it); closes #12", ')" unbalanced on purpose', 'EOF', ')" && git status'].join('\n')
  const calls = invocations(heredocMessage, '/work')
  assert.deepEqual(calls.map((call) => `${call.program} ${call.subcommand}`), ['git commit', 'git status'])
  assert.equal(calls[0].args.at(-1).exact, false, 'the message is built when the command runs, so its text is not known')
})

test('the body of a here-document is text, whatever it says, unless the line hands it to a shell as its script', () => {
  assert.deepEqual(runs('cat <<EOF > notes.md\ngit add .\nEOF'), [])
  assert.deepEqual(runs("cat <<'EOF'\ngit add .\nEOF\ngit status"), ['git status'])
  assert.deepEqual(runs('cat <<-EOF\n\tgit add .\n\tEOF\ngit log'), ['git log'])
  assert.deepEqual(runs('cat <<"END OF IT"\ngit add -A\nEND OF IT\ngit status'), ['git status'])
  assert.deepEqual(runs('cat <<A <<B\ngit add .\nA\ngit add -A\nB\ngit status'), ['git status'], 'two here-documents on one line are both skipped')
  assert.deepEqual(runs('git status <<EOF && git add a.txt\ngit add .\nEOF'), ['git status', 'git add a.txt'], 'the rest of the line the here-document starts on still runs')
  // Ruling 10 changed this: it was `[]` while a script handed to a shell on its input was not read.
  assert.deepEqual(runs('bash <<EOF\ngit add .\nEOF'), ['git add .'], 'a script handed to a shell on its input is read like a command line')
  assert.deepEqual(runs('cat <<EOF\ngit add .'), [], 'a here-document that never ends takes the rest of the text')
})

test('the directory a command runs in follows cd, pushd and git -C through the line', () => {
  assert.deepEqual(places('git commit -m x'), [['/work', true]])
  assert.deepEqual(places('cd src && git commit -m x'), [['/work/src', true]])
  assert.deepEqual(places('cd /elsewhere; git commit -m x'), [['/elsewhere', true]])
  assert.deepEqual(places('cd src; cd ..; git commit -m x'), [['/work', true]])
  assert.deepEqual(places('cd src && cd lib && git commit -m x'), [['/work/src/lib', true]])
  assert.deepEqual(places('pushd src && git commit -m x'), [['/work/src', true]])
  assert.deepEqual(places('cd -P -- src && git commit -m x'), [['/work/src', true]])
  assert.deepEqual(places('git -C sub commit -m x'), [['/work/sub', true]])
  assert.deepEqual(places('cd src && git -C ../other commit -m x'), [['/work/other', true]])
  assert.deepEqual(places('git -C a -C b commit'), [['/work/a/b', true]])
  assert.deepEqual(places('cd && git commit -m x'), [[homedir(), true]])
  assert.deepEqual(places('cd ~/code && git commit -m x'), [[join(homedir(), 'code'), true]])
  assert.deepEqual(places('builtin cd src && git commit -m x'), [['/work/src', true]])
})

test('a cd inside a subshell or a substitution does not move the commands after it', () => {
  assert.deepEqual(places('(cd src && git status); git commit -m x'), [['/work/src', true], ['/work', true]])
  assert.deepEqual(places('echo $(cd src && git status); git commit -m x'), [['/work/src', true], ['/work', true]])
  assert.deepEqual(places('bash -c "cd src && git status"; git commit -m x'), [['/work/src', true], ['/work', true]])
  assert.deepEqual(places('eval "cd src"; git commit -m x'), [['/work/src', true]], 'eval runs in the shell itself, so its cd stays')
})

test('a directory that cannot be read off the line is reported as not read, with the last directory that could be', () => {
  assert.deepEqual(places('cd "$DIR" && git commit -m x'), [['/work', false]])
  assert.deepEqual(places('cd $(git rev-parse --show-toplevel) && git commit -m x').at(-1), ['/work', false])
  assert.deepEqual(places('cd - && git commit -m x'), [['/work', false]])
  assert.deepEqual(places('cd src && cd "$DIR" && git commit -m x'), [['/work/src', false]])
  assert.deepEqual(places('cd "$DIR" && cd sub && git commit -m x'), [['/work/sub', false]], 'a relative step from an unknown place is still unknown')
  assert.deepEqual(places('cd "$DIR" && cd /known && git commit -m x'), [['/known', true]], 'an absolute path is known again')
  assert.deepEqual(places('git -C "$DIR" commit -m x'), [['/work', false]])
  assert.deepEqual(places('popd && git commit -m x'), [['/work', false]])
})

test('an argument made when the command runs is marked as not known, so no rule mistakes it for a literal', () => {
  const [call] = invocations('git add "$FILES" . $(ls) plain', '/work')
  assert.deepEqual(call.args.map((arg) => arg.exact), [true, false, true, false, true])
  assert.equal(call.args[2].text, '.')
  assert.deepEqual(runs('$GIT add .'), [], 'a program named by a variable cannot be known')
})

test('the words shown for a refused command are the ones that were typed, shortened when long', () => {
  assert.equal(invocations('cd src && rtk git   add  . 2>&1', '/work')[0].shown, 'git add .')
  assert.equal(invocations('git commit -m "one two"', '/work')[0].shown, 'git commit -m "one two"')
  const long = invocations(`git commit -m "${'word '.repeat(200)}"`, '/work')[0].shown
  assert.ok(long.length <= 240, `shortened to something a person can read: ${long.length}`)
  assert.ok(long.startsWith('git commit -m "word word'))
})

/** Every command the line runs, whatever its program, each as `program argument argument…`. */
const everything = (line, cwd = '/work') => readCommands(line, cwd).map((command) => [command.program, ...command.args.map((arg) => arg.text)].join(' '))

test('another hook can read every command a line runs, whatever the program, with the same reading the rules use', () => {
  // A hook that must hold `terraform destroy` or count a failing `npm test` reads the line once, the way the rules do.
  assert.deepEqual(everything('cd src && npm test | tail -5; rm -rf build'), ['cd src', 'npm test', 'tail -5', 'rm -rf build'])
  assert.deepEqual(everything('rtk env CI=1 terraform destroy -auto-approve'), ['terraform destroy -auto-approve'], 'what stands in front of a program is set aside')
  assert.deepEqual(everything('echo "terraform destroy"'), ['echo terraform destroy'], 'a command that is only written down is an argument of the command that writes it')
  assert.deepEqual(everything('(cd infra && terraform apply) || echo failed'), ['cd infra', 'terraform apply', 'echo failed'])
  assert.deepEqual(everything('bash -c "npm run build && npm publish"'), ['bash -c npm run build && npm publish', 'npm run build', 'npm publish'], 'a script handed to a shell is read, after the shell that runs it')
  assert.deepEqual(everything('echo "$(kubectl delete ns shop)"').sort(), ['echo ', 'kubectl delete ns shop'].sort(), 'a command inside a substitution runs')

  const [build, publish] = readCommands('cd /srv/shop && npm run build && /usr/local/bin/npm publish --tag "$TAG"', '/work').slice(1)
  assert.equal(build.dir, '/srv/shop', 'each command comes with the directory it runs in')
  assert.equal(build.dirRead, true)
  assert.equal(publish.program, 'npm', 'the program is named without the directory it was found in')
  assert.equal(publish.shown, '/usr/local/bin/npm publish --tag "$TAG"', 'and shown as it was typed')
  assert.deepEqual(publish.args.map((arg) => arg.exact), [true, true, false], 'an argument made when the command runs is marked as not known')
  assert.equal(publish.subcommand, null, 'only git has a command word of its own')

  const [named] = readCommands('"$TOOL" destroy', '/work')
  assert.equal(named.program, null, 'a program named by a variable is reported as a command whose program is not known')
  assert.deepEqual(readCommands('command -v git', '/work'), [], 'looking a program up runs nothing')
})

test('the git and gh commands the rules judge are the same commands the reader reports, in the same order', () => {
  const line = 'cd src && git add a.txt && npm test && git -C ../docs commit -m "docs" && gh pr merge 12 --merge'
  const all = readCommands(line, '/work')
  assert.deepEqual(invocations(line, '/work'), all.filter((command) => command.program === 'git' || command.program === 'gh'))
  assert.deepEqual(all.map((command) => command.program), ['cd', 'git', 'npm', 'git', 'gh'])
  const commit = all[3]
  assert.equal(commit.subcommand, 'commit')
  assert.deepEqual(commit.args.map((arg) => arg.text), ['commit', '-m', 'docs'], 'for git the options ahead of its command are set aside, as they are for the rules')
  assert.equal(commit.dir, '/work/docs')
})

test('a command is found behind the programs that run another: sudo, nice, timeout, stdbuf, caffeinate and arch', () => {
  // Ruling 9. A person who banned `git add .` has banned it with `sudo` in front as well.
  const lines = [
    'sudo git add .',
    'sudo -u deploy git add .',
    'sudo -udeploy git add .',
    'sudo -E -u deploy -- git add .',
    'sudo -nH git add .',
    'sudo --user=deploy git add .',
    'sudo --user deploy git add .',
    'sudo GIT_DIR=.git git add .',
    'nice git add .',
    'nice -n 10 git add .',
    'nice -10 git add .',
    'nice --adjustment=5 git add .',
    'timeout 30 git add .',
    'timeout -s KILL 30s git add .',
    'timeout --signal=KILL -k 5 30 git add .',
    'timeout --foreground 1m git add .',
    'stdbuf -oL git add .',
    'stdbuf -o L -e 0 git add .',
    'stdbuf --output=L git add .',
    'caffeinate git add .',
    'caffeinate -i git add .',
    'caffeinate -dims -t 60 git add .',
    'arch -arm64 git add .',
    'arch -x86_64 git add .',
    'arch -arch arm64 -e A=b git add .',
    'sudo nice -n 5 timeout 30 env A=b git add .',
    'rtk sudo git add .',
    'cd src && sudo /usr/bin/git add .',
  ]
  for (const line of lines) assert.deepEqual(runs(line), ['git add .'], JSON.stringify(line))

  // A word the wrapper takes for itself is not the command, and a wrapper asked to run nothing runs nothing.
  assert.deepEqual(runs('sudo -u git ls'), [], 'the word after -u is the user')
  assert.deepEqual(runs('timeout git add .'), [], 'the word after timeout is how long to wait')
  assert.deepEqual(runs('nice -n git add .'), [], 'the word after -n is the adjustment')
  assert.deepEqual(runs('caffeinate -t git add .'), [])
  assert.deepEqual(runs('sudo -l git add .'), [], 'sudo -l lists what may be run and runs nothing')
  assert.deepEqual(runs('sudo -e git'), [], 'sudo -e edits a file')
  for (const line of ['sudo', 'nice', 'timeout 30', 'caffeinate -i', 'arch']) assert.deepEqual(everything(line), [], `${line}: nothing follows, so nothing is run`)
  assert.deepEqual(everything('sudo -u deploy npm publish'), ['npm publish'], 'the wrapper is set aside for every program, not only git')
})

test('a command is found in what xargs and find -exec are told to run, and a placeholder in it is not a literal', () => {
  // Ruling 9.
  const lines = [
    'xargs git add .',
    'git ls-files -m | xargs git add .',
    'xargs -0 -n 1 git add .',
    'xargs -I{} git add .',
    'xargs -I % -P 4 git add .',
    'xargs --max-args=1 --null git add .',
    'xargs -- git add .',
    'find . -name "*.txt" -exec git add . \\;',
    "find . -type f -execdir git add . ';'",
    'find . -ok git add . \\;',
    'find . -exec echo {} \\; -exec git add . \\;',
    'sudo find . -exec sudo git add . \\;',
  ]
  for (const line of lines) assert.ok(runs(line).includes('git add .'), JSON.stringify(line))

  assert.deepEqual(runs('git ls-files -m | xargs git add'), ['git ls-files -m', 'git add'], 'what xargs adds from its input is not on the line')
  assert.deepEqual(everything('find . -name "*.log" -exec rm {} +'), ['find . -name *.log -exec rm {} +', 'rm {}'], 'find is reported, then what it runs')
  assert.deepEqual(everything('xargs -n 1 rm -f'), ['xargs -n 1 rm -f', 'rm -f'])

  // The name a placeholder stands for exists only when the command runs.
  const [inFind] = invocations('find . -name "*.md" -exec git add {} \\;', '/work')
  assert.deepEqual(inFind.args.map((arg) => [arg.text, arg.exact]), [['add', true], ['{}', false]])
  const [inXargs] = invocations('git ls-files | xargs -I % git add %', '/work').slice(-1)
  assert.deepEqual(inXargs.args.map((arg) => arg.exact), [true, false])

  // What find and xargs take for themselves is not a command.
  assert.deepEqual(runs('find . -name git -newer add'), [])
  assert.deepEqual(runs('xargs -I git echo add'), [])
  assert.deepEqual(runs('xargs'), [])
  assert.deepEqual(runs('find . -exec echo "git add ." \\;'), [], 'a command that is only written down, inside what find runs')

  // -execdir runs in the directory of each file it finds, which the line does not spell out.
  assert.deepEqual(places('find src -execdir git commit -m x \\;'), [['/work', false]])
  assert.deepEqual(places('cd src && find . -exec git commit -m x \\;'), [['/work/src', true]])
})

test('a script handed to a shell on the same line is read like a command line: after -c, in a here-document, in a here-string, and piped in', () => {
  // Ruling 10. A banned command is banned in the script as well, because the same call runs it.
  const lines = [
    'bash -c "git add ."',
    "sh -c 'cd src && git add .'",
    'sudo bash -c "git add ."',
    'eval "git add ."',
    'bash <<EOF\ngit add .\nEOF',
    "sh <<'EOF'\ncd src\ngit add .\nEOF",
    'bash -s <<EOF\ngit add .\nEOF',
    'bash -s -- one two <<EOF\ngit add .\nEOF',
    'bash -e -x <<-EOF\n\tgit add .\n\tEOF',
    'bash -o pipefail <<EOF\ngit add .\nEOF',
    'zsh <<EOF\ngit status\ngit add .\nEOF',
    'bash <<< "git add ."',
    "sh <<< 'cd src && git add .'",
    'echo "git add ." | sh',
    'echo git add . | bash',
    'echo "git status; git add ." | bash -s',
    'echo "git add ." | sudo sh',
    "printf 'git add .\\n' | bash",
    "printf '%s\\n' 'git add .' | sh",
    "cat <<'EOF' | bash\ngit add .\nEOF",
    'cd src && echo "git add ." | sh',
  ]
  for (const line of lines) assert.ok(runs(line).includes('git add .'), JSON.stringify(line))

  // Text that is handed to something else, or to a shell that was given a script of its own, is still only text.
  const notScripts = [
    'bash script.sh <<EOF\ngit add .\nEOF',
    'bash -c "echo hi" <<EOF\ngit add .\nEOF',
    'python3 <<EOF\ngit add .\nEOF',
    'cat <<EOF\ngit add .\nEOF',
    'echo "git add ." | cat',
    'echo "git add ." | tee notes.txt',
    'echo "git add ." | bash script.sh',
    'echo "git add ." && sh',
    'cat notes.txt | sh',
    'bash <<EOF\necho "git add ."\nEOF',
    'bash <<< "echo git add ."',
    'echo "echo git add ." | sh',
  ]
  for (const line of notScripts) assert.deepEqual(runs(line), [], JSON.stringify(line))

  // The script runs in a shell of its own: where it goes, the rest of the line does not follow.
  assert.deepEqual(places('bash <<EOF\ncd src\ngit status\nEOF\ngit commit -m x'), [['/work/src', true], ['/work', true]])
  assert.deepEqual(places('cd src && echo "git status" | sh'), [['/work/src', true]])
  assert.deepEqual(runs('bash <<EOF\ngit add a.txt\nEOF\ngit status'), ['git add a.txt', 'git status'], 'the rest of the line after the here-document still runs')
})

test('a command comes with the text the line itself hands it on its input', () => {
  // What a hook needs to judge `gh api --input -` or a script on standard input.
  const input = (line) => readCommands(line, '/work').at(-1).input
  assert.deepEqual(input('gh api graphql --input - <<EOF\n{"query":"x"}\nEOF'), ['{"query":"x"}'])
  assert.deepEqual(input("gh api x --input - <<< '{\"a\":1}'"), ['{"a":1}'])
  assert.deepEqual(input('echo \'{"a":1}\' | gh api x --input -'), ['{"a":1}'])
  assert.deepEqual(input('cat <<-EOF | gh api x --input -\n\t{"a":1}\n\tEOF'), ['{"a":1}'])
  assert.deepEqual(input('git status'), [], 'a command handed nothing by the line has none')
  assert.deepEqual(input('cat notes.txt | gh api x --input -'), [], 'what a file holds is not on the line')
  assert.deepEqual(input('git log > out.txt'), [], 'a redirection to a file hands the command nothing')
})

test('each command says which commands before it are sure to have succeeded whenever it runs', () => {
  // Ruling 5: only a command joined by `&&` runs once the one before it has succeeded.
  /** For each command of the line, by its words: the words of the commands sure to have succeeded when it runs. */
  const sure = (line) => {
    const commands = readCommands(line, '/work')
    const named = (command) => [command.program, ...command.args.map((arg) => arg.text)].join(' ').trim() // a word made by a substitution has no text
    return Object.fromEntries(commands.map((command) => [named(command), [...command.after].map((id) => named(commands[id]))]))
  }
  assert.deepEqual(sure('a && b && c'), { a: [], b: ['a'], c: ['a', 'b'] })
  assert.deepEqual(sure('a; b && c'), { a: [], b: [], c: ['b'] })
  assert.deepEqual(sure('a\nb && c'), { a: [], b: [], c: ['b'] })
  assert.deepEqual(sure('a &&\nb'), { a: [], b: ['a'] }, 'a new line after `&&` carries the list on')
  assert.deepEqual(sure('a || b && c'), { a: [], b: [], c: [] }, 'when a succeeds, b is skipped and c still runs')
  assert.deepEqual(sure('a && b || c'), { a: [], b: ['a'], c: [] })
  assert.deepEqual(sure('a | b && c'), { a: [], b: [], c: ['b'] }, 'a pipeline succeeds when its last command does')
  assert.deepEqual(sure('a & b'), { a: [], b: [] })
  assert.deepEqual(sure('(a; b) && c'), { a: [], b: [], c: ['b'] }, 'a subshell succeeds when its last command does')
  assert.deepEqual(sure('a && (b && c)'), { a: [], b: ['a'], c: ['a', 'b'] })
  assert.deepEqual(sure('(a); b'), { a: [], b: [] })
  assert.deepEqual(sure('a && b $(c) && d'), { a: [], c: ['a'], b: ['a'], d: ['a', 'b'] }, 'a substitution runs when the command it is in does, and is not a step of the list')
  assert.deepEqual(sure("a && bash -c 'b && c'"), { a: [], 'bash -c b && c': ['a'], b: ['a'], c: ['a', 'b'] }, 'a script handed to a shell starts from what held when the shell ran')
  for (const [i, command] of readCommands('a; b; c', '/work').entries()) assert.equal(command.id, i, 'each command is known by its place in the list')
})
