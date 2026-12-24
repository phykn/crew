// What a run says between two replies: its text blocks, each apart from the last by a blank line, streamed as they are saved
export class Words {
  private blocks: { id?: string; text: string }[] = [];
  private open = '';
  private streamed = false;

  constructor(private onText?: (delta: string) => void) {}

  // A piece of the block now streaming; blank ones wait for words, since a block may turn out to hold none
  add(delta: string) {
    const begun = this.open.trim() !== '';
    this.open += delta;
    if (begun) this.onText?.(delta);
    else if (this.open.trim()) this.emit(this.open);
  }

  // The block is whole: as it streamed, or as the engine gives it, which is streamed now if it was not before
  settle(text = this.open, id?: string) {
    if (!this.open.trim() && text.trim()) this.emit(text);
    this.open = '';
    if (text.trim()) this.blocks.push({ id, text });
  }

  // A block cut off before it was whole, whose answer the engine asks for again
  restart() {
    this.open = '';
  }

  drop(gone: (block: { id?: string; text: string }) => boolean) {
    this.blocks = this.blocks.filter((b) => !gone(b));
  }

  clear() {
    this.blocks = [];
    this.open = '';
    this.streamed = false;
  }

  get text() {
    return [...this.blocks.map((b) => b.text), this.open].filter((text) => text.trim()).join('\n\n');
  }

  private emit(text: string) {
    this.onText?.(this.streamed ? `\n\n${text}` : text);
    this.streamed = true;
  }
}
