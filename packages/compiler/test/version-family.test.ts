import { describe, expect, it } from "vitest";
import {
  compareEditions,
  documentEdition,
  editionSimilarity,
  MINIMUM_EDITION_SIMILARITY,
  requiredEditionSimilarity,
  type DocumentEdition,
} from "../src/version-family.js";

const order = (left: string, right: string) =>
  compareEditions(documentEdition(left), documentEdition(right));

describe("version families", () => {
  it("reads one family from titles and file names in several languages", () => {
    const family = documentEdition("Política de viajes (versión 2)").family;
    expect(family).toBe("politica de viajes");
    expect(documentEdition("politica-de-viajes-v1.docx").family).toBe(family);
    expect(documentEdition("Travel Policy v2.1").version).toEqual([2, 1]);
    expect(documentEdition("Política de viagens versão 3").version).toEqual([
      3,
    ]);
    expect(documentEdition("Security standard rev. 4").version).toEqual([4]);
  });

  it("orders editions by version, else by date", () => {
    expect(
      order("Política de viajes (versión 2)", "politica-de-viajes-v1.docx"),
    ).toBe(1);
    expect(order("Travel policy v2", "Travel policy v10")).toBe(-1);
    expect(order("Travel policy v2.0", "Travel policy v2")).toBe(0);
    expect(order("Price list 2025-03", "Price list 2024-11")).toBe(1);
    expect(order("Price list 2024", "Price list 2025")).toBe(-1);
  });

  it("refuses to order what it cannot compare", () => {
    // Different families.
    expect(order("Travel policy v2", "Returns policy v1")).toBeNull();
    // No shared ordering key.
    expect(order("Travel policy v2", "Travel policy 2024")).toBeNull();
    expect(order("Travel policy", "Travel policy")).toBeNull();
    // A year against a date within it.
    expect(order("Price list 2025", "Price list 2025-03")).toBeNull();
    // Families too short to be distinctive.
    expect(order("Doc v2", "Doc v1")).toBeNull();
    // Words that merely contain the letters of a marker.
    expect(documentEdition("Review 2 of the revenue plan").version).toBeNull();
  });
});

const travelPolicyV1 = `---
id: TRAVEL-V1
title: Travel policy v1
---

# Travel policy

Employees who travel for work must book transport and lodging through the approved travel desk at least ten business days before departure.

Economy class is the default for every flight. Business class requires written approval from a department director when the flight lasts longer than eight hours.

Hotel rooms are reimbursed up to the nightly limit for the destination city. Employees pay any difference above the limit and may not claim it as another expense.

Meals are covered by a daily allowance. Receipts are not required for the allowance, but alcohol is never reimbursed.

Expense reports are submitted within thirty days of returning. Late reports are reviewed by finance and may be rejected.

| Region | Nightly limit | Daily allowance |
| --- | --- | --- |
| Domestic | 150 | 60 |
| Europe | 190 | 75 |
| Asia | 170 | 70 |

Personal travel combined with a business trip is allowed when it adds no cost to the company and the employee records the personal days in the request.

Questions about this policy go to the travel desk, which answers within two business days.
`;

// The next edition: two paragraphs rewritten, the table updated and extended.
const travelPolicyV2 = `---
id: TRAVEL-V2
title: Travel policy v2
---

# Travel policy

Employees who travel for work must book transport and lodging through the approved travel desk at least ten business days before departure.

Economy class is the default for every flight. Premium economy is allowed on overnight flights, and business class is no longer available for internal travel.

Hotel rooms are reimbursed up to the nightly limit for the destination city. Employees pay any difference above the limit and may not claim it as another expense.

Meals are covered by a daily allowance. Receipts are not required for the allowance, but alcohol is never reimbursed.

Expense reports are submitted in the expense application within fifteen days of returning, and reports without receipts for transport are returned.

| Region | Nightly limit | Daily allowance |
| --- | --- | --- |
| Domestic | 160 | 65 |
| Europe | 205 | 80 |
| Asia | 180 | 72 |
| Americas | 210 | 85 |

Personal travel combined with a business trip is allowed when it adds no cost to the company and the employee records the personal days in the request.

Questions about this policy go to the travel desk, which answers within two business days.
`;

// Two different events whose articles follow the same structure.
const championship2014 = `# 2014 regional chess championship

The 2014 regional chess championship was held in Riverton from 3 to 12 May 2014. Forty-two players from nine clubs took part, the largest field since the tournament moved to a Swiss system.

Anna Kovacs won the title with seven and a half points, finishing a full point ahead of the defending champion. Her victory in the sixth round against the top seed, a long endgame with rook and bishop, was later chosen as the game of the year.

The organisers introduced a rapid tiebreak for the first time, although it was not needed. Attendance at the final round was the highest recorded, helped by a live broadcast on the local radio station.

Controversy followed the fourth round, when a player was forfeited for arriving late after a train strike. The appeals committee upheld the decision, and the rules were changed the following year.
`;

const championship2018 = `# 2018 regional chess championship

The 2018 regional chess championship took place in the old town hall of Millbrook between 14 and 22 April 2018. Thirty-six players entered, fewer than in previous years because the national cup was scheduled the same month.

Defending champion Tomas Reyes retained the title on tiebreak after three players finished on six points. Reyes lost only to the youngest participant, a fifteen-year-old who also won the junior prize.

A new time control with an increment from the first move shortened the rounds, and several veteran players criticised the change. The closing ceremony was moved outdoors after a power cut in the hall.

The championship was the last one organised by the founding club, which handed the event to the regional federation after the tournament.
`;

const campeonato2019 = `# Campeonato regional de ajedrez 2019

El campeonato regional de ajedrez de 2019 se disputó en Valdemora entre el 6 y el 14 de abril de 2019. Participaron treinta y ocho jugadores de once clubes, con una presencia récord de jugadoras.

Lucía Ferrer ganó el título con siete puntos tras vencer en la última ronda al favorito, en una partida que duró más de cinco horas. Fue la primera campeona desde la creación del torneo.

La organización estrenó tableros electrónicos que permitieron seguir las partidas en directo desde la biblioteca municipal.
`;

const campeonato2021 = `# Campeonato regional de ajedrez 2021

El campeonato regional de ajedrez de 2021 se celebró en formato reducido por las restricciones sanitarias, con dieciséis jugadores invitados y sin público en la sala.

El título fue para Martín Gil, que no perdió ninguna partida y aseguró la victoria una ronda antes del final. El torneo se jugó a ritmo rápido y en solo cuatro días.

Varias federaciones vecinas enviaron árbitros para cubrir las bajas, y la ceremonia de clausura se retransmitió por internet.
`;

const reglamento2023 = `# Reglamento interno 2023

El horario de atención al público es de lunes a viernes, de nueve a dieciocho horas, salvo en los días festivos del calendario laboral.

Las solicitudes de vacaciones se presentan con un mes de antelación y las aprueba la persona responsable del equipo.

El teletrabajo se permite hasta dos días por semana, siempre que el equipo mantenga la cobertura mínima en la oficina.

Los equipos portátiles se devuelven al departamento de sistemas al finalizar la relación laboral, junto con las credenciales de acceso.

Las incidencias de seguridad se comunican de inmediato al responsable de seguridad mediante el canal interno.

La formación obligatoria en protección de datos se completa durante el primer trimestre de cada año.
`;

// The next annual edition: one rule changed, one added.
const reglamento2024 = `# Reglamento interno 2024

El horario de atención al público es de lunes a viernes, de nueve a dieciocho horas, salvo en los días festivos del calendario laboral.

Las solicitudes de vacaciones se presentan con un mes de antelación y las aprueba la persona responsable del equipo.

El teletrabajo se permite hasta tres días por semana y se registra en la aplicación de presencia del equipo.

Los equipos portátiles se devuelven al departamento de sistemas al finalizar la relación laboral, junto con las credenciales de acceso.

Las incidencias de seguridad se comunican de inmediato al responsable de seguridad mediante el canal interno.

La formación obligatoria en protección de datos se completa durante el primer trimestre de cada año.

Los gastos de desplazamiento se justifican con factura en un plazo de quince días.
`;

const priceList2024 = `# Price list 2024

| Item | Unit | Price |
| --- | --- | --- |
| Standard support plan | month | 120 |
| Extended support plan | month | 240 |
| On-site visit | day | 900 |
| Training session | person | 150 |
| Data migration | project | 4000 |

Prices exclude taxes. Invoices are payable within thirty days.
`;

// Every price changed: figures do not make it a different document.
const priceList2025 = `# Price list 2025

| Item | Unit | Price |
| --- | --- | --- |
| Standard support plan | month | 130 |
| Extended support plan | month | 260 |
| On-site visit | day | 950 |
| Training session | person | 165 |
| Data migration | project | 4500 |

Prices exclude taxes. Invoices are payable within thirty days.
`;

describe("edition content evidence", () => {
  const detects = (
    leftTitle: string,
    left: string,
    rightTitle: string,
    right: string,
  ) =>
    editionSimilarity(left, right) >=
    requiredEditionSimilarity(
      documentEdition(leftTitle),
      documentEdition(rightTitle),
    );

  it("is symmetric, bounded and ignores frontmatter", () => {
    const similarity = editionSimilarity(travelPolicyV1, travelPolicyV2);
    expect(similarity).toBe(editionSimilarity(travelPolicyV2, travelPolicyV1));
    expect(similarity).toBeGreaterThan(0);
    expect(similarity).toBeLessThan(1);
    expect(
      editionSimilarity(
        travelPolicyV1,
        travelPolicyV1.replace("TRAVEL-V1", "OTHER"),
      ),
    ).toBe(1);
    expect(editionSimilarity("", travelPolicyV1)).toBe(0);
    expect(editionSimilarity("---\nid: A\n---\n", "---\nid: A\n---\n")).toBe(0);
  });

  it("detects true editions in English and Spanish", () => {
    // Rewritten paragraphs and an updated table.
    expect(
      detects(
        "Travel policy v1",
        travelPolicyV1,
        "Travel policy v2",
        travelPolicyV2,
      ),
    ).toBe(true);
    // Every figure changed under a bare year.
    expect(
      detects(
        "Price list 2024",
        priceList2024,
        "Price list 2025",
        priceList2025,
      ),
    ).toBe(true);
    expect(
      detects(
        "Reglamento interno 2023",
        reglamento2023,
        "Reglamento interno 2024",
        reglamento2024,
      ),
    ).toBe(true);
  });

  it("rejects different events that share a title family and a structure", () => {
    const english = [
      "2014 regional chess championship",
      "2018 regional chess championship",
    ] as const;
    expect(
      compareEditions(
        ...(english.map(documentEdition) as [DocumentEdition, DocumentEdition]),
      ),
    ).toBe(-1);
    expect(
      detects(english[0], championship2014, english[1], championship2018),
    ).toBe(false);
    expect(
      detects(
        "Campeonato regional de ajedrez 2019",
        campeonato2019,
        "Campeonato regional de ajedrez 2021",
        campeonato2021,
      ),
    ).toBe(false);
    // Even an explicit version marker needs the same document behind it.
    expect(
      detects(
        "Travel policy v1",
        travelPolicyV1,
        "Travel policy v2",
        reglamento2024,
      ),
    ).toBe(false);
  });

  it("keeps the bare-year threshold above the version threshold", () => {
    expect(MINIMUM_EDITION_SIMILARITY.date).toBeGreaterThan(
      MINIMUM_EDITION_SIMILARITY.version,
    );
    expect(
      requiredEditionSimilarity(
        documentEdition("Travel policy v1"),
        documentEdition("Travel policy v2"),
      ),
    ).toBe(MINIMUM_EDITION_SIMILARITY.version);
    expect(
      requiredEditionSimilarity(
        documentEdition("Price list 2024"),
        documentEdition("Price list 2025"),
      ),
    ).toBe(MINIMUM_EDITION_SIMILARITY.date);
  });

  it("separates the measured editions from the events with a wide margin", () => {
    // Editions measure 0.64-1.0 and same-structure events 0.02-0.06, so both
    // thresholds sit well clear of either side rather than on one example.
    for (const [left, right] of [
      [travelPolicyV1, travelPolicyV2],
      [priceList2024, priceList2025],
      [reglamento2023, reglamento2024],
    ] as const)
      expect(editionSimilarity(left, right)).toBeGreaterThan(0.6);
    for (const [left, right] of [
      [championship2014, championship2018],
      [campeonato2019, campeonato2021],
    ] as const)
      expect(editionSimilarity(left, right)).toBeLessThan(0.1);
  });
});
