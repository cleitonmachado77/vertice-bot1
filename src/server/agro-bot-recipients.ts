import { many, run } from './db.js';
import { contactForProducer } from './agro-settings.js';

export type AgroBotRecipient = {
  contactId: string;
  producerId: string;
  name: string;
  phone: string;
  properties: string[];
  audioAccessibility: boolean;
};

/** Produtores da entidade que já têm WhatsApp. Quem ainda não é contato passa a ser. */
export async function listAgroBotRecipients(companyId: string): Promise<AgroBotRecipient[]> {
  const producers = await many<{
    id: string;
    name: string;
    phone: string;
    contact_id: string;
  }>(
    `SELECT id, name, COALESCE(phone, '') AS phone, COALESCE(contact_id, '') AS contact_id
     FROM agro_producers
     WHERE company_odoo_id = $1 AND active = 1
     ORDER BY name ASC`,
    [companyId],
  );
  const linked: { id: string; name: string; phone: string; contactId: string }[] = [];
  for (const producer of producers) {
    if (!producer.phone.trim()) continue;
    const contactId = await contactForProducer(companyId, producer.name, producer.phone, producer.contact_id);
    if (!contactId) continue;
    if (contactId !== producer.contact_id) {
      await run(`UPDATE agro_producers SET contact_id = $2, updated_at = NOW() WHERE id = $1`, [
        producer.id,
        contactId,
      ]);
    }
    linked.push({ id: producer.id, name: producer.name, phone: producer.phone, contactId });
  }
  if (!linked.length) return [];
  const properties = await many<{ producer_id: string; name: string }>(
    `SELECT producer_id, name FROM agro_properties
     WHERE company_odoo_id = $1 AND active = 1 AND producer_id = ANY($2::text[])
     ORDER BY name ASC`,
    [companyId, linked.map((item) => item.id)],
  );
  const audio = await many<{ id: string }>(
    `SELECT id FROM contacts WHERE id = ANY($1::text[]) AND audio_accessibility = 1`,
    [linked.map((item) => item.contactId)],
  );
  const withAudio = new Set(audio.map((row) => row.id));
  return linked.map((producer) => ({
    audioAccessibility: withAudio.has(producer.contactId),
    contactId: producer.contactId,
    producerId: producer.id,
    name: producer.name,
    phone: producer.phone,
    properties: properties.filter((item) => item.producer_id === producer.id).map((item) => item.name),
  }));
}
