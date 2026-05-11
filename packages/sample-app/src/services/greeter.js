'use strict';

function greet(name) {
  const safe = name && name.trim() ? name.trim() : 'stranger';
  return `Hello, ${safe}!`;
}

module.exports = { greet };
