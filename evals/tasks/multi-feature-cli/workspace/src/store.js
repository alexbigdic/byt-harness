const tasks = [
  { id: 1, title: "Write spec", status: "open", priority: "high" },
  { id: 2, title: "Ship release", status: "done", priority: "low" },
  { id: 3, title: "Fix bug", status: "open", priority: "high" },
];

function list(status) {
  return tasks;
}

function stats() {
  return {};
}

module.exports = { list, stats };
