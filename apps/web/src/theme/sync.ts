import { parseChoice, type ThemeChoice, type ThemeController } from './theme';

/**
 * Keeps the theme choice of a signed-in user on their account (Step 7c), so it follows them across devices.
 * - A change made on this page is saved to the account (at once when signed in, else right after sign-in).
 * - Otherwise the account's saved choice is applied here. An account that never chose one (null) changes nothing.
 */
export function createThemeSync(env: { controller: ThemeController; save: (theme: 'LIGHT' | 'DARK' | 'SYSTEM') => Promise<unknown> }) {
  const { controller, save } = env;
  let signedIn = false;
  /** The user changed the theme here and the account does not have it yet. */
  let dirty = false;
  let saving = 0;
  let applyingServer = false;
  let last = controller.choice();

  const push = (choice: ThemeChoice) => {
    saving++;
    return save(choice.toUpperCase() as 'LIGHT' | 'DARK' | 'SYSTEM')
      .then(() => {
        if (controller.choice() === choice) dirty = false;
      })
      .catch(() => undefined) // stays dirty: the next session check tries again
      .finally(() => {
        saving--;
      });
  };

  const unsubscribe = controller.subscribe((choice) => {
    // Also called when the OS theme changes under "system": only a new choice counts.
    if (choice === last) return;
    last = choice;
    if (applyingServer) return;
    dirty = true;
    if (signedIn) void push(choice);
  });

  return {
    /** After /auth/me answered for a signed-in user. `serverTheme`: LIGHT / DARK / SYSTEM, or null. */
    onSession(serverTheme: string | null | undefined) {
      signedIn = true;
      if (dirty) return void push(controller.choice());
      if (saving > 0 || serverTheme == null) return;
      const server = parseChoice(serverTheme);
      if (server === controller.choice()) return;
      applyingServer = true;
      try {
        controller.set(server);
      } finally {
        applyingServer = false;
      }
    },
    onSignedOut() {
      signedIn = false;
    },
    dispose: unsubscribe,
  };
}
