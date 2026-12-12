import { execFileSync } from 'node:child_process';
import { defineConfig } from 'wxt';
import pkg from './package.json' with { type: 'json' };

/**
 * Release tags (v1.2.3) version the extension. Builds after a tag add the commit count as a fourth
 * part, so every reload in chrome://extensions shows a newer version: v0.2.3 + 17 commits = 0.2.3.17.
 * JOBFILL_VERSION overrides it; without git or tags it falls back to package.json.
 */
function extensionVersion(): string {
  if (process.env.JOBFILL_VERSION) return process.env.JOBFILL_VERSION.replace(/^v/, '');
  try {
    const described = execFileSync('git', ['describe', '--tags', '--long', '--match', 'v[0-9]*.[0-9]*.[0-9]*'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const [, version, commits] = /^v(\d+\.\d+\.\d+)-(\d+)-g[0-9a-f]+$/.exec(described) ?? [];
    if (version) return commits === '0' ? version : `${version}.${commits}`;
  } catch {
    // Not a git checkout, or no release tag yet.
  }
  return pkg.version;
}

export default defineConfig({
  srcDir: 'src',
  // Visible folder (WXT's default .output is hidden in file pickers) so Load unpacked can find it.
  outDir: 'dist',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Jobfill',
    version: extensionVersion(),
    description: 'Fill job applications from your saved details and track where you applied. Local by default, with optional sync to your own server.',
    permissions: ['storage', 'unlimitedStorage', 'activeTab', 'alarms', 'downloads', 'scripting'],
    host_permissions: ['<all_urls>'],
    commands: {
      'fill-form': {
        suggested_key: { default: 'Alt+Shift+F' },
        description: 'Fill the application form on this page',
      },
      'open-dashboard': {
        suggested_key: { default: 'Alt+Shift+D' },
        description: 'Open the Jobfill dashboard',
      },
    },
  },
});
