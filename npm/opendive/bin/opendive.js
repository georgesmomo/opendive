#!/usr/bin/env node
// Entry point of the `opendive` launcher. All the logic lives in ../src so it can be tested.
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) {
  console.error(`opendive: Node.js 18 or newer is required (you have ${process.versions.node}).`);
  process.exit(1);
}

const { main } = await import('../src/cli.js');
process.exitCode = await main(process.argv.slice(2));
