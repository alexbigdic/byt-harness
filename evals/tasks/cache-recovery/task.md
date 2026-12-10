Fix the failing async cache tests in this JavaScript project.

The cache must not permanently cache a failed load. After a loader rejects, the
next call for that key must try again. Successful entries must still expire.

Run `npm test`. Do not modify the test.
