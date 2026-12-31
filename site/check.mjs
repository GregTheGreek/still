// Checks the page against its own content security policy, without a browser:
//   node site/check.mjs
// It calls the Worker as Cloudflare does and fails when the page holds a script
// the policy does not allow, an inline handler or style attribute, or an image,
// font, script or stylesheet from another site.
import { createHash } from "node:crypto";
import worker from "./worker.js";

const env = { RELEASES: { get: async () => null, put: async () => {} } };
const response = await worker.fetch(new Request("https://still.gregthegreek.com/"), env, { waitUntil() {} });
const html = await response.text();
const policy = response.headers.get("content-security-policy") ?? "";

const problems = [];
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (!scripts.length) problems.push("the page has no script");
for (const script of scripts) {
  const hash = createHash("sha256").update(script, "utf8").digest("base64");
  if (!policy.includes(`'sha256-${hash}'`)) problems.push("the policy does not allow a script of the page");
}
if (/\son[a-z]+="/.test(html)) problems.push("the page has an inline event handler");
if (/\sstyle="/.test(html)) problems.push("the page has a style attribute");
const outside = [...html.matchAll(/<(?:img|script|link)[^>]*\s(?:src|href)="(https?:[^"]+)"/g)].map((m) => m[1]);
if (outside.length) problems.push(`the page loads from another site: ${outside.join(", ")}`);
for (const name of ["x-frame-options", "x-content-type-options", "referrer-policy"]) {
  if (!response.headers.get(name)) problems.push(`the page has no ${name} header`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("the page matches its content security policy");
