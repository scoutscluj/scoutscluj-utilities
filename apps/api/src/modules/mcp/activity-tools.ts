import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ActivitiesService } from '../activities/activities.service';
import { ActivityType } from '../activities/entities/activity-type.enum';
import { isActivityAdministrator } from '../activities/activity-access';
import { hasOperationalAccess } from '../auth/operational-access';
import { RegistrationService } from '../activity-registrations/registration.service';
import { ParentalConsentService } from '../parental-consent/parental-consent.service';
import { CalendarsService } from '../calendars/calendars.service';
import { PersonalObjectivesService } from '../personal-objectives/personal-objectives.service';
import type { CurrentUser } from '../users/users.types';
import {
  Registry,
  activity,
  date,
  ensure,
  id,
  label,
  page,
  paging,
  pick,
  uuid,
} from './tools';

const detail =
  'id title startDate endDate type status location coordinatorId coordinatorName updatedAt';
const registration = 'id memberName role state revision consentState totalBani';
const consent =
  'id reference activityId status templateVersion draftRevision createdAt archivedAt';

@Injectable()
export class ActivityTools {
  constructor(
    private readonly activities: ActivitiesService,
    private readonly registrations: RegistrationService,
    private readonly parental: ParentalConsentService,
    private readonly calendars: CalendarsService,
    private readonly objectives: PersonalObjectivesService,
  ) {}
  async add(r: Registry, u: CurrentUser, origin: string) {
    const a = this.activities,
      reg = this.registrations;
    r.read('profil', 'Identitatea și drepturile conexiunii.', {}, () => ({
      ...pick(u, 'id displayName councilMember'),
      roles: u.roles,
      write: r.tools.has('obiectiv_nou'),
    }));
    r.read('documente_referinta', 'Statut și regulamente.', {}, () => ({
      statut: origin + '/info/statut',
      regulamente: origin + '/programe/regulamente',
      sediu: origin + '/sediu/regulament',
    }));
    r.read('obiective', 'Obiectivele mele.', paging, async ({ page: n }) =>
      page(await this.objectives.list(u), 'id title deadline', n),
    );
    r.write(
      'obiectiv_nou',
      'Adaugă un obiectiv personal.',
      {
        title: label,
        description: z.string().trim().min(1).max(5000),
        deadline: date,
      },
      (input) => ({
        summary: null,
        execute: () => this.objectives.create(u, input),
      }),
      true,
    );
    r.read(
      'calendar',
      'Evenimente sau rezervări sediu, maximum 93 de zile.',
      {
        source: z.enum(['events', 'headquarters']),
        from: z.iso.datetime({ offset: true }),
        to: z.iso.datetime({ offset: true }),
        cursor: z.string().max(2048).optional(),
      },
      async ({ source, ...query }) => {
        const data = await this.calendars.list(source, query, u.id);
        return {
          items: data.items.map((e) =>
            pick(e, 'title start end allDay location'),
          ),
          nextCursor: data.nextCursor,
          stale: data.stale,
        };
      },
    );
    type Activity = Awaited<ReturnType<ActivitiesService['getActivity']>>;
    const manages = (item: Activity) =>
      hasOperationalAccess(u) || isActivityAdministrator(item, u.id);
    const managed = async (activityId: number) => {
      const item = await a.getActivity(u, activityId);
      ensure(manages(item));
      return { ...pick(item, detail), administratorIds: item.administratorIds };
    };
    r.read(
      'activitati',
      'Lista activităților. Filtru opțional după titlu.',
      { ...paging, search: label.optional() },
      async ({ page: n, search }) =>
        page(
          (await a.listActivities(u)).filter(
            (x) =>
              !search || x.title.toLowerCase().includes(search.toLowerCase()),
          ),
          detail,
          n,
        ),
    );
    r.read(
      'activitate',
      'Detalii și echipa activității.',
      activity,
      async ({ activityId }) => {
        const item = await a.getActivity(u, activityId);
        return {
          ...pick(item, detail),
          administratorIds: item.administratorIds,
        };
      },
    );
    const fields = {
      title: label,
      startDate: date.optional(),
      endDate: date.optional(),
      location: label.optional(),
      type: z.enum(ActivityType),
    };
    r.write(
      'activitate_noua',
      'Creează activitate planificată, fără publicare sau alți administratori.',
      fields,
      (input) => ({
        summary: null,
        execute: () => a.createActivity(u, input),
      }),
      true,
    );
    r.read(
      'inscrieri_eligibile',
      'Activități cu înscrieri vizibile pentru mine.',
      paging,
      async ({ page: n }) => page(await reg.eligibleActivities(u), detail, n),
    );
    r.read(
      'inscrieri_proprii',
      'Înscrierile mele la o activitate.',
      { ...activity, ...paging },
      async ({ activityId, page: n }) =>
        page(await reg.mine(activityId, u), registration, n),
    );
    r.read(
      'inscriere_detalii',
      'Perioada, locurile ocupate, capacitatea și formularul activității. Completează datele beneficiarilor numai în Resurse.',
      activity,
      async ({ activityId }) => {
        const current = await reg.publicPage(activityId, u);
        return {
          ...pick(current.activity, detail),
          ...pick(
            current.settings,
            'opensAt closesAt staffCapacity beneficiaryCapacity totalCapacity feeBani',
          ),
          ...pick(current.counts, 'staff beneficiaries'),
          url: origin + '/activitati/' + activityId,
        };
      },
    );
    r.write(
      'inscriere_echipa',
      'Confirmă participarea mea ca adult în echipă. Pentru beneficiari folosește formularul protejat.',
      activity,
      async ({ activityId }) => {
        const item = ensure(
          (await reg.eligibleActivities(u)).find((x) => x.id === activityId),
        );
        return {
          summary: {
            ...pick(item, detail),
            ...pick(
              (await reg.publicPage(activityId, u)).settings,
              'feeBani staffCapacity totalCapacity opensAt closesAt',
            ),
          },
          execute: () => reg.register(activityId, { role: 'staff' }, u),
        };
      },
    );
    r.read(
      'acord_curent',
      'Starea publicării acordului parental.',
      activity,
      async ({ activityId }) =>
        pick(await this.parental.getCurrentPublication(u, activityId), consent),
    );
    const manager = await a.managesAnyActivity(u);
    if (!manager) return false;
    r.read(
      'echipa_optiuni',
      'Caută persoane eligibile pentru echipă.',
      { search: label.min(2), ...paging },
      async ({ search, page: n }) =>
        page(
          (await a.teamOptions()).filter((x) =>
            x.displayName.toLowerCase().includes(search.toLowerCase()),
          ),
          'id displayName',
          n,
        ),
    );
    r.write(
      'activitate_modifica',
      'Actualizează detaliile sau echipa. Lista administratorIds înlocuiește lista veche.',
      {
        ...activity,
        ...z.object(fields).partial().shape,
        coordinatorId: id.optional(),
        administratorIds: z.array(id).max(30).optional(),
      },
      async ({ activityId, ...patch }) => {
        ensure(Object.keys(patch).length);
        return {
          summary: await managed(activityId),
          execute: () => a.updateActivity(u, activityId, patch),
        };
      },
    );
    r.read(
      'participanti',
      'Participanți, stare înscriere și acord.',
      { ...activity, ...paging },
      async ({ activityId, page: n }) => {
        const overview = await reg.overview(activityId, u);
        return {
          ...page(overview.rows, registration, n),
          ...pick(
            overview.settings,
            'staffCapacity totalCapacity beneficiaryCapacity published',
          ),
        };
      },
    );
    r.write(
      'participare_modifica',
      'Acceptă, respinge sau retrage înscrierea selectată.',
      {
        ...activity,
        registrationId: uuid,
        action: z.enum(['accept', 'reject', 'withdraw']),
      },
      async ({ activityId, registrationId, action }) => {
        await reg.requireManager(u, activityId);
        const row = ensure(
          (await reg.overview(activityId, u)).rows.find(
            (x) => x.id === registrationId,
          ),
        );
        return {
          summary: pick(row, registration),
          execute: () =>
            reg.update(
              activityId,
              registrationId,
              { revision: row.revision, action },
              u,
            ),
        };
      },
    );
    r.write(
      'inscrieri_publicare',
      'Publică sau închide înscrierile cu setările existente.',
      { ...activity, published: z.boolean() },
      async ({ activityId, published }) => {
        const current = await reg.publication(activityId, u);
        return {
          summary: {
            ...(await managed(activityId)),
            ...pick(current, 'revision published state'),
          },
          execute: () =>
            reg.setPublication(activityId, u, {
              published,
              revision: current.revision,
            }),
        };
      },
    );
    r.read(
      'acord_istoric',
      'Istoricul versiunilor acordului.',
      { ...activity, ...paging },
      async ({ activityId, page: n }) =>
        page(await this.parental.listHistory(u, activityId), consent, n),
    );
    r.write(
      'acord_modifica',
      'Modifică echipamentul sau activitățile din acordul existent în setările înscrierii. Dacă înscrierile sunt publice, salvează și publică.',
      {
        ...activity,
        field: z.enum([
          'equipment',
          'commonActivities',
          'specificActivities',
          'equipmentNotes',
        ]),
        value: z.string().trim().min(1).max(1200),
      },
      async ({ activityId, field, value }) => {
        const { settings, data } = await reg.requireManager(u, activityId);
        const current = ensure(data.consent),
          revision = settings?.revision ?? 0;
        return {
          summary: {
            ...(await managed(activityId)),
            revision,
            published: data.published,
          },
          execute: () =>
            reg.saveSettings(u, activityId, {
              revision,
              data: { ...data, consent: { ...current, [field]: value } },
            }),
        };
      },
    );
    return true;
  }
}
