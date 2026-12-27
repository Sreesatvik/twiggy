#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/a7cbba64e22a15054b2f24ceb0b279b69c7460458066ae274f3a59016b83c964/contract';
import endContract from '../../snapshots/a7cbba64e22a15054b2f24ceb0b279b69c7460458066ae274f3a59016b83c964/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/c237f9593b64835344f1822d6fe5b4f7bdfb761faaf659219db4b38ee8f3542d/contract';
import startContract from '../../snapshots/c237f9593b64835344f1822d6fe5b4f7bdfb761faaf659219db4b38ee8f3542d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropIndex({
        schema: 'public',
        table: 'RestaurantHour',
        index: 'RestaurantHour_restaurantId_weekday_idx',
      }),
      this.createIndex({
        schema: 'public',
        table: 'RestaurantHour',
        index: 'RestaurantHour_restaurantId_weekday_key',
        columns: ['restaurantId', 'weekday'],
        extras: { unique: true },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
