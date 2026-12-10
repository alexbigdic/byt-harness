const { format } = require("./format.js");

function report(value) {
  return format(value);
}

module.exports = { report };
