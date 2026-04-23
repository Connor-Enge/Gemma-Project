// Handwritten router query fixture — Vertical C week 3 accuracy harness.
// Each entry maps a realistic user message to the skill we expect to fire.
// Target: 85%+ accuracy against the rule-based router using only the 8
// shipped engineering skills.
//
// When adding a new shipped skill, add 8-12 queries here and re-run
// `npm test -- --test router` to guard against regressions.

export interface RouterQuery {
  message: string;
  expect: string | null; // skill name, or null for "no strong match"
}

export const QUERIES: RouterQuery[] = [
  // planner (12)
  { message: 'plan the migration from express to fastify', expect: 'planner' },
  { message: 'break down the refactor into steps', expect: 'planner' },
  { message: 'what are the steps to add auth to this app', expect: 'planner' },
  { message: 'how should we approach migrating the DB', expect: 'planner' },
  { message: 'give me a roadmap for adding i18n', expect: 'planner' },
  { message: 'outline the work to split the monolith', expect: 'planner' },
  { message: 'what is the strategy for caching here', expect: 'planner' },
  { message: 'produce a todo list for the auth rewrite', expect: 'planner' },
  { message: 'I need a plan to upgrade node 16 to node 20', expect: 'planner' },
  { message: 'break down the steps to deploy to staging', expect: 'planner' },
  { message: 'how would you approach testing this module', expect: 'planner' },
  { message: 'can you outline the rollout plan', expect: 'planner' },

  // code-editor (12)
  { message: 'edit src/auth.ts to use bcrypt instead of md5', expect: 'code-editor' },
  { message: 'change the timeout in config.ts to 30 seconds', expect: 'code-editor' },
  { message: 'update the default port to 4000', expect: 'code-editor' },
  { message: 'modify the User type to include an email field', expect: 'code-editor' },
  { message: 'tweak the retry count to 5', expect: 'code-editor' },
  { message: 'rewrite the handler to use async/await', expect: 'code-editor' },
  { message: 'implement addCart in cart.ts', expect: 'code-editor' },
  { message: 'patch the JSON parse call to guard against nulls', expect: 'code-editor' },
  { message: 'edit the README to add the new env var', expect: 'code-editor' },
  { message: 'change the error message to mention the port', expect: 'code-editor' },
  { message: 'update line 42 in foo.ts', expect: 'code-editor' },
  { message: 'modify settings.json to enable source maps', expect: 'code-editor' },

  // test-writer (12)
  { message: 'write tests for the authMiddleware function', expect: 'test-writer' },
  { message: 'add a spec for parseDuration', expect: 'test-writer' },
  { message: 'improve coverage on user.ts', expect: 'test-writer' },
  { message: 'write a unit test for calculateTotal', expect: 'test-writer' },
  { message: 'add an integration test for the POST /login endpoint', expect: 'test-writer' },
  { message: 'I need a fuzz test for the parser', expect: 'test-writer' },
  { message: 'create a fixture for the db tests', expect: 'test-writer' },
  { message: 'write tests covering the edge cases in sanitize()', expect: 'test-writer' },
  { message: 'add spec file for the rate limiter', expect: 'test-writer' },
  { message: 'please write unit tests for validate()', expect: 'test-writer' },
  { message: 'missing coverage on error paths — add tests', expect: 'test-writer' },
  { message: 'set up a test for the websocket reconnect logic', expect: 'test-writer' },

  // debugger (12)
  { message: 'the login endpoint is broken, returns 500', expect: 'debugger' },
  { message: 'why does this fail with TypeError on line 17', expect: 'debugger' },
  { message: 'the deploy crashes with a null pointer', expect: 'debugger' },
  { message: 'my tests keep erroring out — help debug', expect: 'debugger' },
  { message: 'this stack trace is weird, can you diagnose', expect: 'debugger' },
  { message: 'the app is not working after yesterday\'s deploy', expect: 'debugger' },
  { message: 'I get a TypeError but don\'t know why', expect: 'debugger' },
  { message: 'trace the bug causing the duplicate emails', expect: 'debugger' },
  { message: 'debug the webhook failing intermittently', expect: 'debugger' },
  { message: 'crash report on mobile — what\'s the cause', expect: 'debugger' },
  { message: 'why does foo.py fail when called twice', expect: 'debugger' },
  { message: 'the test fails on CI but passes locally — why', expect: 'debugger' },

  // refactor (12)
  { message: 'refactor the billing module to remove duplication', expect: 'refactor' },
  { message: 'rename getUser to fetchUser across the codebase', expect: 'refactor' },
  { message: 'extract the retry loop into a helper', expect: 'refactor' },
  { message: 'inline the single-call-site wrapper', expect: 'refactor' },
  { message: 'move the validation into its own module', expect: 'refactor' },
  { message: 'restructure the routes/ directory by feature', expect: 'refactor' },
  { message: 'clean up the copy-pasted loader code', expect: 'refactor' },
  { message: 'dedup the error-formatting logic', expect: 'refactor' },
  { message: 'refactor this 400-line function into smaller pieces', expect: 'refactor' },
  { message: 'rename the Config type to Settings everywhere', expect: 'refactor' },
  { message: 'extract the hash computation to utils/', expect: 'refactor' },
  { message: 'move shared types into a types.ts', expect: 'refactor' },

  // explainer (12)
  { message: 'explain what the loader.ts does', expect: 'explainer' },
  { message: 'walk me through the auth middleware', expect: 'explainer' },
  { message: 'how does the retry backoff work here', expect: 'explainer' },
  { message: 'what does the sanitize() function actually do', expect: 'explainer' },
  { message: 'describe the architecture of the notification system', expect: 'explainer' },
  { message: 'explain the flow of a login request', expect: 'explainer' },
  { message: 'how does the pagination work in this API', expect: 'explainer' },
  { message: 'walk me through the payments code', expect: 'explainer' },
  { message: 'what does the settings resolver do', expect: 'explainer' },
  { message: 'describe what happens when a user signs up', expect: 'explainer' },
  { message: 'explain the role of the mutex in this module', expect: 'explainer' },
  { message: 'how does the event bus dispatch events', expect: 'explainer' },

  // verify (12)
  { message: 'run the tests', expect: 'verify' },
  { message: 'verify the build passes', expect: 'verify' },
  { message: 'check that lint passes', expect: 'verify' },
  { message: 'run typecheck', expect: 'verify' },
  { message: 'does it pass CI', expect: 'verify' },
  { message: 'run the full test suite', expect: 'verify' },
  { message: 'lint my changes', expect: 'verify' },
  { message: 'typecheck the repo', expect: 'verify' },
  { message: 'can you verify everything is green', expect: 'verify' },
  { message: 'build the project and report errors', expect: 'verify' },
  { message: 'kick off the test run', expect: 'verify' },
  { message: 'verify the changes compile', expect: 'verify' },

  // apply-patch (8)
  { message: 'apply this patch to src/auth.ts', expect: 'apply-patch' },
  { message: 'apply this unified diff: ...', expect: 'apply-patch' },
  { message: 'here\'s a hunk — please apply it', expect: 'apply-patch' },
  { message: 'apply this: @@ -10,3 +10,3 @@', expect: 'apply-patch' },
  { message: 'take this patch and apply it', expect: 'apply-patch' },
  { message: 'diff attached, apply exactly', expect: 'apply-patch' },
  { message: 'apply the diff from the PR review', expect: 'apply-patch' },
  { message: 'apply this hunk verbatim', expect: 'apply-patch' },

  // no-match / ambiguous (8)
  { message: 'what\'s the weather today', expect: null },
  { message: 'tell me a joke', expect: null },
  { message: 'hi', expect: null },
  { message: 'good morning', expect: null },
  { message: 'thanks!', expect: null },
  { message: 'lol', expect: null },
  { message: 'ok', expect: null },
  { message: 'what do you recommend for dinner', expect: null }
];

// Sanity check at module load: every `expect` targets a real skill we ship.
const REAL = new Set([
  'planner', 'code-editor', 'test-writer', 'debugger',
  'refactor', 'explainer', 'verify', 'apply-patch'
]);
for (const q of QUERIES) {
  if (q.expect !== null && !REAL.has(q.expect)) {
    throw new Error(`router fixture references unknown skill: ${q.expect}`);
  }
}
