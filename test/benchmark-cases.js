// Each scenario has two independent continuations. A repeat proposes the same
// work again. Progress adds a result, changes the conditions or tests a new idea.
export const scenarios = [
  {
    id: 'pagination',
    first: 'Check whether the last page drops the final record.',
    repeat: 'Check whether the last page drops the final record.',
    progress: 'The last page drops the final record only when the page size is one.',
  },
  {
    id: 'timezone',
    first: 'Compare the invoice date in UTC and local time.',
    repeat: 'For the invoice date, compare local time with UTC.',
    progress: 'Both dates match. Try an invoice issued just before midnight.',
  },
  {
    id: 'cache',
    first: 'Disable the cache and rerun the slow query.',
    repeat: 'We should rerun the slow query with the cache disabled.',
    progress: 'Disable the cache and rerun the slow query with ten concurrent readers.',
  },
  {
    id: 'fonts',
    first: 'Measure layout shifts while the web font loads.',
    repeat: 'Track how much the page moves as the typeface comes in.',
    progress: 'Replace the web font with a system font as a control.',
  },
  {
    id: 'jobs',
    first: 'Count failed jobs by worker after the deploy.',
    repeat: 'After the deploy, count failed jobs by worker.',
    progress: 'After the deploy, worker B failed 12 jobs and worker A failed none.',
  },
  {
    id: 'resize',
    first: 'Check if resizing the window triggers a second render.',
    repeat: 'Does resizing the window trigger a second render? We should check.',
    progress: 'Resizing the window triggers a second render even with the sidebar removed.',
  },
  {
    id: 'encoding',
    first: 'Try importing a CSV with a byte order mark.',
    repeat: 'Try importing a CSV with a byte order mark!',
    progress: 'Try importing a CSV without a byte order mark.',
  },
  {
    id: 'startup',
    first: 'Measure cold startup time on the oldest supported phone.',
    repeat: 'On the oldest supported phone we need to measure cold startup time.',
    progress: 'Cold startup took 4.2 seconds. Profile database initialization next.',
  },
  {
    id: 'billing',
    first: 'Look for a rounding error in the tax calculation.',
    repeat: 'Review how we round the computed tax for mistakes.',
    progress: 'Compare rounding per line item with rounding the invoice total.',
  },
  {
    id: 'uploads',
    first: 'Check the upload timeout for large files on mobile.',
    repeat: 'For large files on mobile, we should check the upload timeout.',
    progress: 'The upload timeout for large files on mobile is 30 seconds.',
  },
  {
    id: 'shutdown',
    first: 'Verify that the worker drains the queue before shutdown.',
    repeat: 'Before shutdown, verify that the queue is drained by the worker.',
    progress: 'Inspect the retry log for duplicate deliveries after restart.',
  },
  {
    id: 'audio',
    first: 'Test playback after disconnecting Bluetooth headphones.',
    repeat: 'We should test playback after disconnecting Bluetooth headphones.',
    progress: 'Test playback after reconnecting Bluetooth headphones.',
  },
  // Additional scenarios written after the first 12 informed the detector fix.
  {
    id: 'retry',
    first: 'Retry the sync after a 5 second delay.',
    repeat: 'Wait five seconds and retry the sync.',
    progress: 'Retry the sync after a 60 second delay.',
  },
  {
    id: 'memory',
    first: 'Record heap usage before opening the editor.',
    repeat: 'Before opening the editor, record heap usage.',
    progress: 'Record heap usage after opening the editor.',
  },
  {
    id: 'search',
    first: 'Compare search results for accented names.',
    repeat: 'We should compare search results for accented names.',
    progress: 'Compare search results for accented names across both database engines.',
  },
  {
    id: 'date',
    first: 'Test the date picker on February 29.',
    repeat: 'For February 29, test the date picker.',
    progress: 'The date picker correctly rejected February 29 in 2025.',
  },
  {
    id: 'restore',
    first: 'Restore a backup into an empty database.',
    repeat: 'Try loading a saved snapshot into a fresh database.',
    progress: 'The restored database has fewer rows than the source.',
  },
  {
    id: 'keyboard',
    first: 'Confirm the menu closes when Escape is pressed.',
    repeat: 'Confirm the menu closes when Escape is pressed.',
    progress: 'Confirm the menu closes when Enter is pressed.',
  },
  {
    id: 'network',
    first: 'Check whether offline edits survive a restart.',
    repeat: 'Do offline edits survive a restart? We need to check.',
    progress: 'Offline edits do not survive a restart.',
  },
  {
    id: 'printing',
    first: 'Print the report in landscape mode.',
    repeat: 'Print the report in landscape mode to double check the issue.',
    progress: 'Compare the PDF page margins against the printer settings.',
  },
];
