/** Test/prod crash injection: exits only when `process.env.KILL_AT === name`. */
export function crashPoint(name: string): void {
  if (process.env.KILL_AT === name) {
    process.exit(137);
  }
}
