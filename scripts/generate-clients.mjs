import { createRequire } from 'node:module';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const requireFromApi = createRequire(path.join(rootDir, 'api', 'package.json'));

const { createFromRoot } = requireFromApi('codama');
const { rootNodeFromAnchor } = requireFromApi('@codama/nodes-from-anchor');
const { default: renderVisitor } = requireFromApi('@codama/renderers-js');

const idlPath = path.join(rootDir, 'target', 'idl', 'pesa402.json');
const clientsPkgDir = path.join(rootDir, 'clients', 'ts', 'pesa402');
const apiOut = path.join(rootDir, 'api', 'src', 'generated', 'pesa402');

const idl = JSON.parse(readFileSync(idlPath, 'utf8'));
const codama = createFromRoot(rootNodeFromAnchor(idl));

rmSync(clientsPkgDir, { recursive: true, force: true });
mkdirSync(clientsPkgDir, { recursive: true });
await codama.accept(renderVisitor(clientsPkgDir, { importExtension: 'js' }));

rmSync(apiOut, { recursive: true, force: true });
mkdirSync(apiOut, { recursive: true });
cpSync(path.join(clientsPkgDir, 'src', 'generated'), apiOut, { recursive: true });

console.log('Generated Codama Kit clients at:', path.join(clientsPkgDir, 'src', 'generated'), 'and', apiOut);
