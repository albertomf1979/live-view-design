// Loaded before the tests (package.json): the servers they start make no captures unless a test asks for them, so running
// the suite does not open a browser for each one.
process.env.LVD_BROWSER ??= 'none'
