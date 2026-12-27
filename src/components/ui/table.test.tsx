import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

describe("Table", () => {
  it("é um contêiner de consulta e nunca rola na horizontal", () => {
    const { container } = render(
      <Table>
        <TableHeader><TableRow><TableHead>A</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell>1</TableCell></TableRow></TableBody>
      </Table>,
    );
    const caixa = container.querySelector('[data-slot="table-container"]')!;
    expect(caixa.className).toContain("@container");
    expect(caixa.className).toContain("overflow-x-clip");
    expect(caixa.className).not.toContain("overflow-x-auto");
  });

  it("células podem quebrar linha (sem whitespace-nowrap por padrão)", () => {
    const { container } = render(
      <Table>
        <TableHeader><TableRow><TableHead>A</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell>1</TableCell></TableRow></TableBody>
      </Table>,
    );
    expect(container.querySelector('[data-slot="table-cell"]')!.className).not.toContain("whitespace-nowrap");
    expect(container.querySelector('[data-slot="table-head"]')!.className).not.toContain("whitespace-nowrap");
  });
});
