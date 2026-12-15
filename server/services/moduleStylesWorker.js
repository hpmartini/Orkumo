/** Worker thread of moduleStyles.js: compiles once, posts the CSS, ends */
import fs from 'fs';
import { parentPort, workerData } from 'worker_threads';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss3';
import { hostBuild, hostSources, tailwindConfig } from '../../config/tailwind.js';

const { hostRoot, uiFiles } = workerData;
// sources where there are some (dev), else the built client; a stale build beside sources is not read
const host = fs.existsSync(`${hostRoot}/index.tsx`) ? hostSources(hostRoot) : hostBuild(hostRoot);
const { css } = await postcss([
  tailwindcss({
    ...tailwindConfig,
    corePlugins: { preflight: false }, // the host's own CSS has the reset
    content: [
      ...host,
      ...uiFiles.map((file) => ({ raw: fs.readFileSync(file, 'utf8'), extension: 'js' })),
    ],
  }),
]).process('@tailwind components; @tailwind utilities;', { from: undefined });
parentPort.postMessage(css);
