# Deployment

Releases are built in CI and shipped with a tag. To roll back a release,
check out the previous tag and redeploy it. The deploy pipeline runs on
GitHub Actions, and every artifact is content addressed.

- `byt deploy --tag v1.2.3`
- rollback: `byt deploy --tag <previous>`
- staging is deployed automatically from main

Never deploy on Friday without an on-call engineer.
