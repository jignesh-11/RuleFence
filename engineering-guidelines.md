# Engineering Guidelines

Project-specific engineering lessons, accumulated by the PDLC.

The apply flow reads this file at the start of every session and, whenever it
fixes a runtime error, appends one line in the format:

  Pattern: <what caused it> -> Fix: <what prevents it>

Add your own standing coding rules above this line; PDLC only appends lessons.

Pattern: ESLint env es6 flags BigInt as no-undef -> Fix: set env es2022 in .eslintrc.cjs for ES2022 BigInt arithmetic.
