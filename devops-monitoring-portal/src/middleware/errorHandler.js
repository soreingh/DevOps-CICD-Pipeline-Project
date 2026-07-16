/**
 * Last-resort Express error handler: API consumers get JSON, page requests get
 * plain text. Never leaks stack traces or error details to the client.
 */
// The unused 4th parameter is required: Express identifies error handlers by arity.
function errorHandler(err, req, res, next) {
  console.error('Unhandled error:', err);
  if (req.path.startsWith('/api')) {
    return res.status(500).json({ error: 'Internal Server Error' });
  }
  res.status(500).send('Internal Server Error');
}

module.exports = errorHandler;
