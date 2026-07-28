export function greet(name: string): string {
  return helper(name);
}

export class Greeter {
  say(msg: string): void {
    console.log(msg);
  }
}

export interface Person {
  name: string;
}

export const VERSION = 1;

greet("world");
