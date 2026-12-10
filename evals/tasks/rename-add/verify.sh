set -e
! grep -R "\badd\b" src test
npm test
