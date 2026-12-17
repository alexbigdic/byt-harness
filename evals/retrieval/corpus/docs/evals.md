# Evaluations

Eval tasks live in `evals/tasks/<name>` with a task description, an optional
fixture workspace, an optional setup script and a verify script. The runner
copies the fixture to a temp directory, runs the agent with yolo permissions,
then executes verify.sh; exit code 0 means the task passed.

`byt eval --task <name>` runs one task, `--repeat 3` repeats it, `--json`
prints a machine-readable report, and `-j 3` runs tasks in parallel. The
default regression model is `deepseek-v4.1-flash`.
