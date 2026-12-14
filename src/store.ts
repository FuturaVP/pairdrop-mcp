import fs from "node:fs";
import path from "node:path";

export interface PairedDevice {
  alias: string;
  secret: string;
}

/** Pairing secrets on disk. Re-read on every access because agent sessions share it. */
export class DeviceStore {
  private file: string;

  constructor(dir: string) {
    this.file = path.join(dir, "devices.json");
  }

  all(): PairedDevice[] {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as PairedDevice[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private save(devices: PairedDevice[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(devices, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  add(alias: string, secret: string): void {
    this.save([...this.all().filter((d) => d.alias !== alias && d.secret !== secret), { alias, secret }]);
  }

  replaceSecret(oldSecret: string, newSecret: string): void {
    this.save(this.all().map((d) => (d.secret === oldSecret ? { ...d, secret: newSecret } : d)));
  }

  removeSecret(secret: string): void {
    this.save(this.all().filter((d) => d.secret !== secret));
  }
}
