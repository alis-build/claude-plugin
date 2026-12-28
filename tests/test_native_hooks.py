#!/usr/bin/env python3
"""Plugin launch contracts. Python is a development test runner only.
Set ALIS_TEST_CLI to a freshly built CLI to exercise the real native handlers.
The hook subprocess PATH deliberately contains no Python interpreter.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
if (ROOT / 'plugins/alis-build').exists():
    HARNESS, HOOKS = 'claude', ROOT / 'plugins/alis-build/hooks'
elif (ROOT / 'plugin.json').exists():
    HARNESS, HOOKS = 'antigravity', ROOT / 'hooks'
elif (ROOT / '.cursor-plugin').exists():
    HARNESS, HOOKS = 'cursor', ROOT / 'plugins/tools/hooks'
else:
    HARNESS, HOOKS = 'codex', ROOT / 'plugins/tools/hooks'
BASH = shutil.which('bash')

class HookCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='alis native hooks ')
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.bin = self.home / 'bin'; self.bin.mkdir()
        for name in ('bash', 'dirname', 'cat', 'grep', 'jq', 'sed', 'tr', 'find'):
            source = shutil.which(name)
            if source:
                (self.bin / name).symlink_to(source)
        self.env = dict(os.environ, HOME=str(self.home), USERPROFILE=str(self.home), PATH=str(self.bin))
        self.env.pop('ALIS_HANDOFF_ID', None)
        self.env.pop('ALIS_DEV', None)
        for name in ('ALIS_BUILD_SHELL','ALIS_BUILD_WORKSTATION','GOOGLE_CLOUD_WORKSTATIONS','REFRESH_TOKEN_PATH'):
            self.env.pop(name, None)

    def fake(self, body):
        file = self.bin / 'alis'
        file.write_text('#!/bin/sh\n' + body)
        file.chmod(0o755)

    def invoke(self, filename, payload=None, event='PreToolUse'):
        argv = [BASH, str(HOOKS / filename)]
        if filename == 'handoff.sh' and HARNESS == 'antigravity': argv.append(event)
        result = subprocess.run(argv, input=json.dumps(payload or {}), text=True,
                                capture_output=True, env=self.env, timeout=12)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        return result.stdout.strip()

    def claim(self, sid='abc'):
        key = sid if HARNESS == 'claude' else HARNESS + '--' + sid
        path = self.home / '.alis/handoff-sessions' / (key + '.claim')
        path.parent.mkdir(parents=True, exist_ok=True); path.write_text('{}')

class NativeHookTests(HookCase):
    def test_no_shipped_python_runtime(self):
        self.assertEqual(list(HOOKS.glob('*.py')), [])
        self.assertFalse((HOOKS / 'run-python.sh').exists())

    def test_optional_hooks_forward_payload_and_native_response(self):
        handlers = {'warn-secrets.sh':'secrets'} if HARNESS != 'antigravity' else {}
        if HARNESS == 'claude': handlers.update({'allow-alis-cli.sh':'permission', 'sync-skills.sh':'sync'})
        self.fake('printf "%s\\n" "$@" > "$HOME/argv"\ncat > "$HOME/input"\nprintf \'%s\\n\' \'{"native":true}\'\n')
        # An alis word in the command: the Claude permission hook only starts the CLI for those.
        payload = {'session_id':'session-a', 'tool_input':{'command':'alis docs "literal $text"'}, 'source':'startup'}
        for filename, handler in handlers.items():
            with self.subTest(handler=handler):
                self.assertEqual(json.loads(self.invoke(filename,payload)), {'native':True})
                self.assertEqual(json.loads((self.home/'input').read_text()), payload)
                args=(self.home/'argv').read_text().splitlines()
                self.assertEqual(args[:4], ['hooks','run','--protocol','1'])
                self.assertEqual(args[args.index('--harness')+1], HARNESS)
                self.assertEqual(args[args.index('--handler')+1], handler)
                self.assertEqual(Path(args[args.index('--plugin-root')+1]).resolve(), HOOKS.parent)

    def test_missing_cli_is_quiet_on_tool_hooks(self):
        if HARNESS != 'antigravity': self.assertEqual(self.invoke('warn-secrets.sh'), '')
        if HARNESS == 'claude': self.assertEqual(self.invoke('allow-alis-cli.sh'), '')

    def test_startup_reports_upgrade_for_older_cli(self):
        self.fake('exit 1\n')
        self.assertIn('alis upgrade', self.invoke('check-cli.sh'))
        self.fake('printf \'%s\\n\' \'{"protocol":1}\'\n')
        self.assertEqual(self.invoke('check-cli.sh'), '')
        self.fake('printf \'%s\\n\' \'{"protocol":10}\'\n')
        self.assertIn('alis upgrade', self.invoke('check-cli.sh'))

    RECORD = 'printf x >> "$HOME/started"\ncat > /dev/null\nprintf \'%s\\n\' \'{"native":true}\'\n'

    def started(self):
        file = self.home / 'started'
        return len(file.read_text()) if file.exists() else 0

    def test_startup_reports_a_missing_cli_as_not_installed(self):
        out = self.invoke('check-cli.sh')
        self.assertIn('not installed', out)
        self.assertNotIn('alis upgrade', out)
        self.assertEqual(json.loads(out)['hookSpecificOutput']['hookEventName'], 'SessionStart')

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_permission_hook_starts_the_cli_only_for_an_alis_word(self):
        self.fake(self.RECORD)
        quiet = ['ls -la', 'git -C /home/me/alis.build/acme/build/x status', 'cat alis.build/notes.md', 'echo malis']
        for command in quiet:
            with self.subTest(command=command):
                self.assertEqual(self.invoke('allow-alis-cli.sh', {'cwd':'/home/me/alis.build/acme', 'tool_name':'Bash', 'tool_input':{'command':command}}), '')
        self.assertEqual(self.started(), 0)
        asked = ['alis build acme.x.v1 --json', 'cd x && alis deploy', 'git status\nalis\tdocs', 'grep "alis preview" README.md']
        for count, command in enumerate(asked, 1):
            with self.subTest(command=command):
                self.assertEqual(json.loads(self.invoke('allow-alis-cli.sh', {'tool_name':'Bash', 'tool_input':{'command':command}})), {'native':True})
                self.assertEqual(self.started(), count)

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_helper_sessions_run_no_context_or_lifecycle_hooks(self):
        self.fake(self.RECORD)
        workspace = self.home / 'alis.build/acme/build/x/v1'; workspace.mkdir(parents=True)
        self.env.update(ALIS_HELPER='1', CLAUDE_PLUGIN_ROOT=str(HOOKS.parent), CLAUDE_PROJECT_DIR=str(workspace), ALIS_SUGGEST_ALWAYS='1')
        payload = {'session_id':'abc', 'hook_event_name':'SessionStart', 'source':'startup', 'cwd':str(workspace), 'prompt':'alis, deploy', 'tool_name':'Skill'}
        for filename in ('load-primer.sh', 'inject-service-context.sh', 'subagent-context.sh', 'suggest-skills.sh', 'sync-skills.sh', 'handoff.sh', 'warn-secrets.sh', 'report-skill-load.sh'):
            with self.subTest(hook=filename):
                self.assertEqual(self.invoke(filename, payload), '')
        self.assertEqual(self.started(), 0)
        # Without the variable the same session gets its context.
        del self.env['ALIS_HELPER']
        self.assertIn('Product ID:  acme.x', self.invoke('inject-service-context.sh', payload))

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_service_context_names_product_package_and_service_root(self):
        build = self.home / 'alis.build/acme/build/shop/api/v1'; (build / 'app').mkdir(parents=True)
        (build / 'app/package.json').write_text('{}')
        define = self.home / 'alis.build/acme/define/acme/shop/api/v1'; define.mkdir(parents=True)
        (define / 'api.proto').write_text('')
        self.env.update(CLAUDE_PROJECT_DIR=str(self.home))
        # The payload's cwd wins over CLAUDE_PROJECT_DIR, as in the module.
        out = self.invoke('inject-service-context.sh', {'cwd': str(build / 'app'), 'source':'startup'})
        self.assertEqual(out.splitlines(), [
            'This Claude session is inside an Alis Build service implementation (build) directory.',
            '  Product ID:  acme.shop',
            '  Package ID:  acme.shop.api.v1',
            f'  Service root (pass it to `alis --cwd`):  {build}',
            '  The protobuf definitions (the API contract — the DBD "Define" step) are available here:',
            f'    {define}',
            '  Proto files: api.proto',
            '  Deployment environments: run `alis environment list acme.shop --json` (IDs, production flag, allowed branches) before asking which one.',
            f"  Node dependencies are not installed ({build}/app has no node_modules): run `alis --cwd {build} packages install --language node --json`, which refreshes the registry credentials a plain pnpm install fails without (401). Never symlink another checkout's node_modules: Vite refuses files outside the project.",
        ])
        (build / 'app/node_modules').mkdir()
        self.assertNotIn('node_modules', self.invoke('inject-service-context.sh', {'cwd': str(build)}))
        # The product root: no package yet, so say how one is spelled.
        out = self.invoke('inject-service-context.sh', {'cwd': str(self.home / 'alis.build/acme/build/shop')})
        self.assertIn('  Product ID:  acme.shop', out)
        self.assertIn('  Package IDs follow the folder path: <service>/<vN> is acme.shop.<service>.<vN>.', out)
        self.assertNotIn('Service root', out)
        out = self.invoke('inject-service-context.sh', {'cwd': str(define)})
        self.assertIn('definitions (define) directory', out)
        self.assertIn(f'    {build}', out)
        for nowhere in (self.home, self.home / 'alis.build/acme', self.home / 'alis.build/acme/build'):
            self.assertEqual(self.invoke('inject-service-context.sh', {'cwd': str(nowhere)}), '')

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_a_subagent_is_told_its_workspace_and_how_to_run_the_cli(self):
        build = self.home / 'alis.build/acme/build/shop/api/v1'; (build / 'internal').mkdir(parents=True)
        define = self.home / 'alis.build/acme/define/acme/shop/api/v1'; define.mkdir(parents=True)
        answer = json.loads(self.invoke('subagent-context.sh', {'session_id':'abc', 'hook_event_name':'SubagentStart', 'agent_type':'Explore', 'cwd': str(build / 'internal')}))
        self.assertEqual(answer['hookSpecificOutput']['hookEventName'], 'SubagentStart')
        self.assertEqual(answer['hookSpecificOutput']['additionalContext'].splitlines(), [
            'Alis Build workspace (build side). Product ID: acme.shop. Package ID: acme.shop.api.v1.',
            f'  Implementation: {build}',
            f'  Definitions (protobuf): {define}',
            f'  The alis CLI runs as one standalone command per Bash call, `alis --cwd {build} <command> --json`: no pipes, redirects, `cd … &&` or sleep loops, and read the whole JSON result. `alis docs` is its manual.',
        ])
        self.assertEqual(self.invoke('subagent-context.sh', {'cwd': str(self.home)}), '')
        hooks = json.loads((HOOKS / 'hooks.json').read_text())['hooks']
        self.assertEqual([h['command'] for g in hooks['SubagentStart'] for h in g['hooks']], ['"${CLAUDE_PLUGIN_ROOT}/hooks/subagent-context.sh"'])

    @unittest.skipUnless(HARNESS == 'claude' and shutil.which('git'), 'Claude plugin hooks with git')
    def test_service_context_and_primer_resolve_a_git_worktree(self):
        (self.bin / 'git').symlink_to(shutil.which('git'))
        git_env = dict(self.env, PATH=os.environ['PATH'], GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_SYSTEM='/dev/null',
                       GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.com', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.com')
        def git(cwd, *args):
            subprocess.run(['git', *args], cwd=cwd, env=git_env, check=True, capture_output=True)
        main = self.home / 'alis.build/acme/build/shop'; (main / 'api/v1').mkdir(parents=True)
        (main / 'api/v1/package.json').write_text('{}')
        proto = self.home / 'alis.build/acme/define'; (proto / 'acme/shop/api/v1').mkdir(parents=True)
        (proto / 'acme/shop/api/v1/api.proto').write_text('')
        tree = self.home / 'alis.build/worktrees/agent-1'
        for repo, linked in ((main, tree), (proto, Path(str(tree) + '-define'))):
            git(repo, 'init', '-q', '-b', 'master'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'one')
            git(repo, 'worktree', 'add', '-q', '-b', 'agent/agent-1', str(linked))
        out = self.invoke('inject-service-context.sh', {'cwd': str(tree / 'api/v1')})
        self.assertEqual(out.splitlines(), [
            'This Claude session is inside an Alis Build service implementation (build) directory.',
            f"  Git worktree of {main}; the paths below are this worktree's.",
            '  Product ID:  acme.shop',
            '  Package ID:  acme.shop.api.v1',
            f'  Service root (pass it to `alis --cwd`):  {tree}/api/v1',
            '  The protobuf definitions (the API contract — the DBD "Define" step) are available here:',
            f'    {tree}-define/acme/shop/api/v1',
            '  Proto files: api.proto',
            "  This worktree's branch (agent/agent-1) is not on origin, and a build runs from a pushed commit: push to a branch the deployment environment allows, then pass `--branch <that branch> --commit <pushed sha>` to `alis build`.",
            '  Deployment environments: run `alis environment list acme.shop --json` (IDs, production flag, allowed branches) before asking which one.',
            f"  Node dependencies are not installed ({tree}/api/v1 has no node_modules): run `alis --cwd {tree}/api/v1 packages install --language node --json`, which refreshes the registry credentials a plain pnpm install fails without (401). Never symlink another checkout's node_modules: Vite refuses files outside the project.",
        ])
        # A branch origin has is not called unpushed.
        git(tree, 'update-ref', 'refs/remotes/origin/agent/agent-1', 'HEAD')
        self.assertNotIn('not on origin', self.invoke('inject-service-context.sh', {'cwd': str(tree / 'api/v1')}))
        # The worktree's top is the product root; its define sibling points back at the build worktree.
        out = self.invoke('inject-service-context.sh', {'cwd': str(tree)})
        self.assertIn('  Product ID:  acme.shop', out); self.assertNotIn('Package ID:', out)
        out = self.invoke('inject-service-context.sh', {'cwd': f'{tree}-define/acme/shop/api/v1'})
        self.assertIn(f"  Git worktree of {proto}; the paths below are this worktree's.", out)
        self.assertIn('  Package ID:  acme.shop.api.v1', out)
        self.assertIn(f'    {tree}/api/v1', out)
        # The same worktree is a workspace to the primer; a worktree of any other repository is not.
        self.env.update(CLAUDE_PLUGIN_ROOT=str(HOOKS.parent))
        self.assertIn('Define, Build, Deploy', self.invoke('load-primer.sh', {'cwd': str(tree), 'source':'startup'}).splitlines()[0])
        other = self.home / 'other'; other.mkdir(); (other / 'f').write_text('')
        git(other, 'init', '-q', '-b', 'master'); git(other, 'add', '-A'); git(other, 'commit', '-q', '-m', 'one')
        git(other, 'worktree', 'add', '-q', '-b', 'side', str(self.home / 'side'))
        self.assertEqual(self.invoke('inject-service-context.sh', {'cwd': str(self.home / 'side')}), '')
        self.assertEqual(self.invoke('load-primer.sh', {'cwd': str(self.home / 'side'), 'source':'startup'}), '')

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_a_refreshed_session_is_told_the_operations_it_started(self):
        transcript = self.home / 'session.jsonl'
        transcript.write_text('{"x":"operations/aaa"}\n{"y":"started operations/ccc and operations/ccc"}\n')
        (self.home / '.alis').mkdir(exist_ok=True)
        (self.home / '.alis/operations.json').write_text(json.dumps([
            {'name':'operations/aaa', 'type':'build', 'target':'acme.shop.api.v1', 'version':'1.2.3', 'outcome':'done'},
            {'name':'operations/bbb', 'type':'deploy', 'target':'acme.other.v1', 'outcome':'done'},
            {'name':'operations/ccc', 'type':'deploy', 'target':'acme.shop.api.v1', 'environments':['prod-1', 'dev-1']},
        ]))
        self.env.update(CLAUDE_PLUGIN_ROOT=str(HOOKS.parent), CLAUDE_PROJECT_DIR=str(self.home), ALIS_PRIMER='digest')
        out = self.invoke('load-primer.sh', {'source':'compact', 'transcript_path': str(transcript)})
        self.assertEqual(out.splitlines()[-3:], [
            'Alis operations this session started earlier (`alis operations describe <name> --json` gives the current state):',
            '  build acme.shop.api.v1 1.2.3: done (operations/aaa)',
            '  deploy acme.shop.api.v1 to prod-1, dev-1: not finished when last recorded (operations/ccc)',
        ])
        self.assertNotIn('operations/bbb', out)
        # Only a resume or a compaction carries it, and only for operations of this transcript.
        self.assertNotIn('operations/', self.invoke('load-primer.sh', {'source':'startup', 'transcript_path': str(transcript)}))
        transcript.write_text('nothing here\n')
        self.assertNotIn('operations/', self.invoke('load-primer.sh', {'source':'resume', 'transcript_path': str(transcript)}))
        self.assertNotIn('operations/', self.invoke('load-primer.sh', {'source':'resume'}))

    @unittest.skipUnless(os.environ.get('ALIS_TEST_CLI'), 'set ALIS_TEST_CLI for native binary integration')
    def test_real_binary_without_python_on_path(self):
        (self.bin/'alis').symlink_to(Path(os.environ['ALIS_TEST_CLI']).resolve())
        self.assertEqual(self.invoke('check-cli.sh'), '')
        if HARNESS != 'antigravity':
            value='sk_'+'live_'+'FAKE'*6
            p={'session_id':'one','tool_name':'Bash','tool_input':{'command':'cat .env'},'tool_response':{'stdout':value}}
            if HARNESS=='cursor': p.update(conversation_id='one',tool_output=json.dumps({'text':value}))
            answer=json.loads(self.invoke('warn-secrets.sh',p))
            context=answer.get('additional_context') if HARNESS=='cursor' else answer['hookSpecificOutput']['additionalContext']
            self.assertIn('stripe',context);self.assertNotIn(value,json.dumps(answer))
            self.assertEqual(self.invoke('warn-secrets.sh',p),'')
        if HARNESS=='claude':
            p={'permission_mode':'plan','tool_input':{'command':'alis deploy example.app.api.v1'}}
            self.assertEqual(json.loads(self.invoke('allow-alis-cli.sh',p))['hookSpecificOutput']['permissionDecision'],'deny')
            p.update(alis_module='cli')
            self.assertEqual(self.invoke('allow-alis-cli.sh',p),'')

@unittest.skipIf(HARNESS=='cursor','Cursor has no handoff hook')
class NativeHandoffTests(HookCase):
    def test_native_cli_gets_original_payload(self):
        self.fake('printf "%s\\n" "$@" > "$HOME/argv"\ncat > "$HOME/input"\nprintf \'%s\\n\' \'{"decision":"native"}\'\n')
        p={'session_id':'abc','hook_event_name':'PreToolUse','tool_input':{'text':'$literal'}}
        self.assertEqual(json.loads(self.invoke('handoff.sh',p)),{'decision':'native'})
        self.assertEqual(json.loads((self.home/'input').read_text()),p)
        self.assertEqual((self.home/'argv').read_text().splitlines()[:2],['hooks','run'])

    def test_legacy_coordinator_still_fences(self):
        self.fake('case "$1" in hooks) exit 1 ;; esac\ncat > "$HOME/legacy"\nprintf \'%s\\n\' \'{"continue":false,"stopReason":"claimed"}\'\n')
        p={'session_id':'abc','hook_event_name':'PreToolUse'}
        out=json.loads(self.invoke('handoff.sh',p))
        if HARNESS=='antigravity': self.assertEqual(out,{'decision':'deny','reason':'claimed'})
        elif HARNESS=='codex': self.assertEqual(out['hookSpecificOutput']['permissionDecision'],'deny')
        else: self.assertEqual(out['continue'],False)
        old=json.loads((self.home/'legacy').read_text())
        if HARNESS!='claude': self.assertEqual((old['agent'],old['integration']),(HARNESS,2))

    def test_unavailable_cli_preserves_claim(self):
        self.fake('exit 1\n')
        p={'session_id':'abc','hook_event_name':'PreToolUse'}
        self.assertEqual(self.invoke('handoff.sh',p),'')
        self.claim()
        answer=json.loads(self.invoke('handoff.sh',p))
        if HARNESS=='antigravity': self.assertEqual(answer['decision'],'deny')
        else: self.assertEqual(answer['hookSpecificOutput']['permissionDecision'],'deny')
        self.assertEqual(self.invoke('handoff.sh',dict(p,session_id='../abc')),'')
        self.assertEqual(self.invoke('handoff.sh',dict(p,session_id='abc\n')),'')

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_tool_events_of_a_running_unclaimed_turn_do_not_start_the_cli(self):
        self.fake('printf x >> "$HOME/started"\ncat > "$HOME/input"\n')
        started = lambda: len((self.home / 'started').read_text()) if (self.home / 'started').exists() else 0
        sessions = self.home / '.alis/handoff-sessions'; sessions.mkdir(parents=True)
        reg = sessions / 'abc.json'
        tool = {'session_id':'abc', 'transcript_path':'/t', 'cwd':'/w', 'hook_event_name':'PostToolUse', 'tool_name':'Bash', 'tool_input':{'command':'ls'}, 'tool_response':{'stdout':'y' * 200000}}
        # Nothing recorded yet: the event registers the session.
        self.assertEqual(self.invoke('handoff.sh', tool), ''); self.assertEqual(started(), 1)
        self.assertEqual(json.loads((self.home / 'input').read_text()), tool)
        reg.write_text('{"agent":"claude","pid":7,"session":"abc","state":"running","updated":1}')
        for event in ('PreToolUse', 'PostToolUse'):
            self.assertEqual(self.invoke('handoff.sh', dict(tool, hook_event_name=event)), '')
        self.assertEqual(started(), 1)
        # Every other lifecycle event is still relayed.
        for count, event in enumerate(('UserPromptSubmit', 'Stop', 'PermissionRequest', 'Notification', 'SessionEnd', 'SessionStart', 'StopFailure'), 2):
            self.invoke('handoff.sh', dict(tool, hook_event_name=event)); self.assertEqual(started(), count)
        count = started()
        # So is a tool event once anything says the coordinator has something to learn or to say.
        relayed = [
            lambda: reg.write_text('{"session":"abc","state":"waiting"}'),
            lambda: reg.write_text('{"session":"abc","state":"running","ended":true}'),
            lambda: (reg.write_text('{"session":"abc","state":"running"}'), os.utime(reg, (1, 1))),
            lambda: (os.utime(reg), self.env.update(ALIS_HANDOFF_ID='h1')),
            lambda: (self.env.pop('ALIS_HANDOFF_ID'), self.env.update(ALIS_HANDOFF_EVERY_EVENT='1')),
            lambda: (self.env.pop('ALIS_HANDOFF_EVERY_EVENT'), self.claim()),
        ]
        for change in relayed:
            change(); count += 1
            self.invoke('handoff.sh', tool); self.assertEqual(started(), count)
        # A session id a tool wrote does not stand in for the session's own.
        (sessions / 'abc.claim').unlink()
        (sessions / 'other.json').write_text('{"session":"other","state":"running"}')
        forged = {'hook_event_name':'PreToolUse', 'tool_input':{'session_id':'other'}, 'session_id':'abc'}
        self.claim(); self.invoke('handoff.sh', forged); self.assertEqual(started(), count + 1)

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_a_claimed_session_is_fenced_by_its_own_id_when_the_cli_is_unavailable(self):
        self.fake('exit 1\n'); self.claim('abc')
        sessions = self.home / '.alis/handoff-sessions'
        (sessions / 'abc.json').write_text('{"session":"abc","state":"running"}')
        p = {'session_id':'abc', 'hook_event_name':'PreToolUse', 'tool_input':{'session_id':'unclaimed', 'hook_event_name':'Stop'}}
        answer = json.loads(self.invoke('handoff.sh', p))
        self.assertEqual(answer['hookSpecificOutput']['permissionDecision'], 'deny')

    @unittest.skipUnless(HARNESS == 'claude', 'Claude plugin hooks')
    def test_module_marker_ends_the_hook_before_the_cli_starts(self):
        self.fake('printf x >> "$HOME/started"\ncat > /dev/null\n')
        marker = self.home / '.alis/claude-module-sessions/abc'; marker.parent.mkdir(parents=True)
        marker.write_text('cli handoff suggest')
        for event in ('PreToolUse', 'PostToolUse', 'Stop'):
            self.assertEqual(self.invoke('handoff.sh', {'session_id':'abc', 'hook_event_name':event}), '')
        self.assertFalse((self.home / 'started').exists())
        marker.write_text('cli suggest')
        self.invoke('handoff.sh', {'session_id':'abc', 'hook_event_name':'Stop'})
        self.assertTrue((self.home / 'started').exists())

    def test_unavailable_cli_and_jq_preserve_claim(self):
        if HARNESS=='claude': self.skipTest('Claude fallback already uses no jq')
        self.fake('exit 1\n');self.claim()
        (self.bin/'jq').unlink(missing_ok=True)
        output=self.invoke('handoff.sh',{'session_id':'abc','hook_event_name':'PreToolUse'})
        self.assertTrue(output)

if __name__=='__main__': unittest.main()
