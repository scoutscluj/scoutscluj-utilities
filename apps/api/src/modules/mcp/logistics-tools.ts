import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { InventoryService } from '../inventory/inventory.service';
import { KitchenService } from '../kitchen/kitchen.service';
import { KitchenMealSlot } from '../kitchen/entities/kitchen.enums';
import { hasRole } from '../auth/guards/roles.guard';
import { UserRole } from '../users/entities/user-role.enum';
import type { CurrentUser } from '../users/users.types';
import {
  Registry,
  activity,
  ensure,
  id,
  label,
  page,
  paging,
  pick,
} from './tools';

const itemFields =
  'id name category subcategory condition quantity locationDescription isConsumable updatedAt';
const mealFields = 'id kitchenDayId slot name attendanceTotal';
const recipeFields = 'id name servings';
const needs =
  'ingredientId ingredientName unit neededQuantity remainingQuantity estimatedCost';
const purchase = 'id name date method status';

@Injectable()
export class LogisticsTools {
  constructor(
    private readonly inventory: InventoryService,
    private readonly kitchen: KitchenService,
  ) {}
  add(r: Registry, u: CurrentUser, manager: boolean) {
    const inv = this.inventory,
      k = this.kitchen;
    r.read(
      'inventar',
      'Caută articole de inventar.',
      { ...paging, search: label.optional(), category: label.optional() },
      async ({ page: n, ...filters }) => {
        const list = await inv.listItems({
          ...filters,
          page: String(n),
          pageSize: '25',
        });
        return {
          ...pick(list, 'page pageSize total'),
          items: list.items.map((v) => pick(v, itemFields)),
        };
      },
    );
    r.read(
      'inventar_optiuni',
      'Categorii, locații și stări disponibile.',
      {},
      () => inv.getOptions(),
    );
    r.read(
      'inventar_articol',
      'Detaliile unui articol de inventar.',
      { itemId: id },
      async ({ itemId }) => pick(await inv.getItem(itemId), itemFields),
    );
    if (hasRole(u.roles, UserRole.Moderator)) {
      const fields = {
        name: label,
        quantity: z.int().min(0).max(100000),
        category: label.optional(),
        subcategory: label.optional(),
        locationDescription: label.optional(),
        condition: label.optional(),
        isConsumable: z.boolean().optional(),
      };
      r.write(
        'inventar_adauga',
        'Adaugă un articol în inventar.',
        fields,
        (input) => ({
          summary: { name: input.name },
          execute: () => inv.createItem(u, input),
        }),
      );
      r.write(
        'inventar_modifica',
        'Actualizează articolul de inventar.',
        { itemId: id, ...z.object(fields).partial().shape },
        async ({ itemId, ...patch }) => {
          ensure(Object.keys(patch).length);
          return {
            summary: pick(await inv.getItem(itemId), itemFields),
            execute: () => inv.updateItem(u, itemId, patch),
          };
        },
      );
      r.write(
        'inventar_sterge',
        'Șterge articolul și imaginea asociată.',
        { itemId: id },
        async ({ itemId }) => ({
          summary: pick(await inv.getItem(itemId), itemFields),
          execute: () => inv.deleteItem(u, itemId),
        }),
      );
    }
    if (!manager && !u.roles.includes(UserRole.FinanceManager)) return;
    const query = { ...activity, ...paging };
    r.read(
      'ingrediente',
      'Catalogul ingredientelor.',
      query,
      async ({ activityId, page: n }) =>
        page(
          await k.listIngredients(u, activityId),
          'id name category defaultUnit defaultPricePerUnit',
          n,
        ),
    );
    r.read(
      'retete',
      'Rețete disponibile și porții.',
      query,
      async ({ activityId, page: n }) =>
        page(await k.listRecipes(u, activityId), recipeFields, n),
    );
    r.read(
      'meniu',
      'Zile, mese și necesar de ingrediente.',
      query,
      async ({ activityId, page: n }) => {
        const { overview } = ensure(await k.inspectPlan(u, activityId));
        return {
          days: page(overview.days, 'id date', n),
          meals: page(overview.meals, mealFields, n),
          ingredients: page(overview.ingredientNeeds, needs, n),
        };
      },
    );
    r.read(
      'aprovizionare',
      'Achiziții planificate și cantități.',
      { ...query, eventId: id.optional() },
      async ({ activityId, page: n, eventId }) => {
        const { events } = ensure(await k.inspectPlan(u, activityId));
        return eventId
          ? page(
              ensure(events.find((x) => x.id === eventId)).items,
              'id ingredientId ingredientName quantity unit',
              n,
            )
          : page(events, purchase, n);
      },
    );
    if (!manager) return;
    r.write(
      'bucatarie_plan',
      'Creează planul sau actualizează numărul de participanți.',
      { ...activity, defaultParticipantCount: id.max(5000) },
      async ({ activityId, defaultParticipantCount }) => ({
        summary: pick(
          (await k.inspectPlan(u, activityId, true))?.overview.plan,
          'id defaultParticipantCount',
        ),
        execute: () =>
          k.createOrUpdatePlan(u, activityId, { defaultParticipantCount }),
      }),
    );
    r.write(
      'masa_noua',
      'Planifică o masă.',
      {
        ...activity,
        kitchenDayId: id,
        slot: z.enum(KitchenMealSlot),
        name: label,
      },
      async ({ activityId, ...input }) => {
        const { overview } = ensure(await k.inspectPlan(u, activityId, true));
        return {
          summary: pick(
            ensure(overview.days.find((d) => d.id === input.kitchenDayId)),
            'id date',
          ),
          execute: () => k.createMeal(u, activityId, input),
        };
      },
    );
    r.write(
      'masa_reteta',
      'Alocă o rețetă unei mese.',
      { ...activity, mealId: id, recipeId: id },
      async ({ activityId, mealId, recipeId }) => {
        const { overview } = ensure(await k.inspectPlan(u, activityId, true));
        const meal = ensure(overview.meals.find((m) => m.id === mealId));
        const recipe = ensure(
          (await k.listRecipes(u, activityId)).find((x) => x.id === recipeId),
        );
        return {
          summary: {
            ...pick(meal, mealFields),
            recipes: meal.recipes.map((x) => x.recipeId),
            recipe: pick(recipe, recipeFields),
          },
          execute: () => k.assignRecipe(u, activityId, mealId, { recipeId }),
        };
      },
    );
    r.write(
      'aprovizionare_noua',
      'Creează o listă de achiziții.',
      { ...activity, name: label },
      async ({ activityId, name }) => ({
        summary: pick(
          ensure(await k.inspectPlan(u, activityId, true)).overview.plan,
          'id activityId',
        ),
        execute: () => k.createProcurementEvent(u, activityId, { name }),
      }),
    );
    r.write(
      'aprovizionare_completeaza',
      'Adaugă necesarul rămas la lista de achiziții.',
      { ...activity, eventId: id },
      async ({ activityId, eventId }) => {
        const { events, overview } = ensure(
          await k.inspectPlan(u, activityId, true),
        );
        const event = ensure(events.find((x) => x.id === eventId));
        return {
          summary: {
            ...pick(event, purchase),
            items: overview.ingredientNeeds
              .filter((x) => x.remainingQuantity > 0)
              .map((x) => pick(x, needs)),
          },
          execute: () => k.addRemainingToProcurement(u, activityId, eventId),
        };
      },
    );
  }
}
