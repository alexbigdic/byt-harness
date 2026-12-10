const store = require("./store");

const [command, ...args] = process.argv.slice(2);

if (command === "list") {
  for (const task of store.list()) {
    console.log(`${task.id}. ${task.title} [${task.status}/${task.priority}]`);
  }
} else if (command === "stats") {
  console.log(store.stats());
} else {
  console.error("usage: node src/cli.js <list|stats>");
  process.exit(1);
}
