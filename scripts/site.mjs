import { buildSite } from "../src/site.mjs";

const USAGE =
  "Usage: npm run --silent site -- --version <v> --out <dir> [--archive <dir>] [--home <md>] [--notes <md>] [--title <t>] [--summary <s>] [--spa-url <url>] [--site-url <url>] [--commit <sha>] [--no-latest] [--offline] [--replace mod=target] [--cache <dir>] <target>";

const args = process.argv.slice(2);
const opts = { replace: [], markLatest: true };
const positional = [];

try {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    const next = () => {
      const val = args[++i];
      if (val === undefined) throw new Error(`${arg} requires a value\n${USAGE}`);
      return val;
    };
    if (arg === "--version") opts.version = next();
    else if (arg === "--out") opts.outDir = next();
    else if (arg === "--archive") opts.archiveDir = next();
    else if (arg === "--home") opts.home = next();
    else if (arg === "--notes") opts.notes = next();
    else if (arg === "--title") opts.title = next();
    else if (arg === "--summary") opts.summary = next();
    else if (arg === "--spa-url") opts.spaUrl = next();
    else if (arg === "--site-url") opts.siteUrl = next();
    else if (arg === "--commit") opts.commit = next();
    else if (arg === "--cache") opts.cacheDir = next();
    else if (arg === "--replace") opts.replace.push(next());
    else if (arg === "--offline") opts.offline = true;
    else if (arg === "--no-latest") opts.markLatest = false;
    else if (arg.startsWith("--")) throw new Error(`Unknown option "${arg}"\n${USAGE}`);
    else positional.push(arg);
  }

  const [target] = positional;
  if (!target || !opts.version || !opts.outDir || positional.length > 1) throw new Error(USAGE);
  const result = await buildSite({ ...opts, target, cwd: process.cwd() });
  console.log(
    `Built site at ${result.outDir} (${result.version}, ${result.index.versions.length} archived version${result.index.versions.length === 1 ? "" : "s"}).`,
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
