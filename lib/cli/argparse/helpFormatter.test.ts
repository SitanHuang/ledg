import { describe, expect, it } from 'vitest';
import { Maybe, Ok } from '../../core/types.ts';
import { Command } from './command.ts';
import { HelpFormatter } from './helpFormatter.ts';
import { Option, OptionValue } from './option.ts';

class PeriodCommand extends Command {
  readonly seen: string[] = [];

  readonly quarterlyOption = new Option({ name: "quarterly", type: "boolean", description: "Quarterly periods." });
  readonly quaterlyOption = new Option({ name: "quaterly", type: "boolean", hidden: true });

  constructor() {
    super("period", "Test command.");
    this.setOption(this.quarterlyOption);
    this.setOption(this.quaterlyOption);
  }

  protected override consumeOption(option: Option, _value: OptionValue): Maybe {
    this.seen.push(option.name);
    return Ok;
  }

  override run(): Promise<Maybe> {
    return Promise.resolve(Ok);
  }
}

describe('hidden options', () => {
  it('are left out of help', () => {
    const help = HelpFormatter.format(new PeriodCommand());

    expect(help).toContain('--quarterly');
    expect(help).not.toContain('--quaterly');
  });

  it('are still accepted', () => {
    const command = new PeriodCommand();
    command.exec(['--quaterly']);

    expect(command.seen).toEqual(['quaterly']);
  });
});
