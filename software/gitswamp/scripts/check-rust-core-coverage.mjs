import { appendFileSync, readFileSync } from "node:fs";

const threshold = 80;
const core = [
  "src/commands/branch_workflow.rs",
  "src/commands/commits.rs",
  "src/commands/commit_composer.rs",
  "src/commands/conflicts.rs",
  "src/commands/diff.rs",
  "src/commands/interactive_rebase.rs",
  "src/commands/stash.rs",
  "src/services/conflict_preview.rs",
  "src/services/stash_service.rs",
];
const reportPath = process.argv[2];
if (!reportPath) throw new Error("Pass a cargo llvm-cov JSON summary.");

const report = JSON.parse(readFileSync(reportPath, "utf8"));
const files = new Map();
const summary = ["### Backend coverage", ""];
for (const block of report.data) {
  for (const file of block.files) {
    const path = file.filename.replaceAll("\\", "/");
    const source = core.find(name => path === name || path.endsWith(`/${name}`));
    if (source) files.set(source, file.summary.lines);
  }
  const { covered, count } = block.totals.lines;
  const message = `Backend LLVM line coverage: ${(covered / count * 100).toFixed(2)}% (${covered}/${count}); whole-backend target: 80%.`;
  console.log(message);
  summary.push(message, "");
}

for (const name of core) {
  const lines = files.get(name);
  if (!lines?.count) {
    console.error(`${name}: missing from coverage report.`);
    summary.push(`- \`${name}\`: missing from coverage report.`);
    process.exitCode = 1;
    continue;
  }
  const coverage = lines.covered / lines.count * 100;
  console.log(`${name}: ${coverage.toFixed(2)}% (${lines.covered}/${lines.count}), minimum ${threshold}%.`);
  summary.push(`- \`${name}\`: ${coverage.toFixed(2)}% (${lines.covered}/${lines.count}), minimum ${threshold}%.`);
  if (coverage < threshold) process.exitCode = 1;
}

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);
