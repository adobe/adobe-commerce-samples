/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/
export const MAX_GENERATED_ROWS = 5;

const NAMES = [
  "Ceramic planter",
  "Linen basket",
  "Desk organizer",
  "Travel tumbler",
  "Oak tray",
  "Canvas tote",
];

// Generate a synthetic product with a fresh identity, avoiding accidental replay collisions.
export function generateProduct() {
  const id = crypto.randomUUID();
  return {
    sku: `DEMO-${id}`,
    name: `${NAMES[Math.floor(Math.random() * NAMES.length)]} ${id.slice(0, 4)}`,
    price: Math.round((5 + Math.random() * 95) * 100) / 100,
  };
}

// Build a bounded import or a sync feed that updates a visible product and adds new SKUs.
export function generateRows(count, products = null) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_GENERATED_ROWS) {
    throw new Error(
      `Choose a whole number between 1 and ${MAX_GENERATED_ROWS}.`,
    );
  }
  const rows = Array.from({ length: count }, () => generateProduct());
  if (!products) {
    return rows;
  }
  return rows.map((row, index) => {
    if (index === 0 && products[0]) {
      return {
        sku: products[0].sku,
        name: products[0].name,
        price: row.price,
      };
    }
    return row;
  });
}
