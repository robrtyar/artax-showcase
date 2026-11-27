import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram, type Listing, type ListingKind, type ListingPeriod } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { Banner, Card, Spinner } from '../components/Layout';
import { HeroBanner, Icon, IconTile } from '../components/ui';
import { errorText, t } from '../i18n';
import { preparePhoto } from '../photo';
import { haptic, tg } from '../telegram';

// «Ищут» убрано по решению владельца: только объявления «сдают» и свои машины.
type Tab = 'OFFER' | 'MINE';

/**
 * Доска объявлений (бывшая «Аренда»).
 *
 * Парк здесь площадка, а не сторона сделки: ни денег, ни договоров, ни
 * подтверждений. Люди находят друг друга и договариваются сами — поэтому
 * экран сведён к трём вещам: посмотреть, разместить, связаться.
 */
export function ListingsScreen() {
  const [tab, setTab] = useState<Tab>('OFFER');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState<ListingKind | null>(null);
  const [info, setInfo] = useState<'how' | 'payouts' | null>(null);

  if (creating) {
    return <ListingForm kind={creating} onDone={() => setCreating(null)} />;
  }
  if (openId) {
    return <ListingDetails id={openId} onBack={() => setOpenId(null)} />;
  }
  if (info) {
    return <InfoPage kind={info} onBack={() => setInfo(null)} />;
  }

  return (
    <div className="screen">
      <HeroBanner variant="rent" title={t('listings.heroTitle')} subtitle={t('listings.heroSubtitle')} />

      <div className="segmented segmented--pills" role="tablist">
        {(['OFFER', 'MINE'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            className="segmented__item"
            aria-selected={tab === v}
            onClick={() => setTab(v)}
          >
            {v === 'OFFER' ? t('listings.tabListings') : t('listings.tabMyCars')}
          </button>
        ))}
      </div>

      {tab === 'MINE' ? (
        <MyListings onOpen={setOpenId} />
      ) : (
        <ListingsList kind="OFFER" onOpen={setOpenId} />
      )}

      <button
        className="btn btn--primary btn--icon"
        onClick={() => {
          haptic('tap');
          setCreating('OFFER');
        }}
      >
        <Icon name="plus" size={26} />
        {t('listings.postOffer')}
      </button>

      <div className="tiles">
        <button type="button" className="info-card" onClick={() => setInfo('how')}>
          <Icon name="car" size={30} />
          <span className="info-card__title">{t('listings.howTitle')}</span>
          <span className="info-card__foot">
            <span>{t('listings.howSub')}</span>
            <span className="round-btn">
              <Icon name="arrowRight" size={20} />
            </span>
          </span>
        </button>
        <button type="button" className="info-card" onClick={() => setInfo('payouts')}>
          <Icon name="calendar" size={30} />
          <span className="info-card__title">{t('listings.payTitle')}</span>
          <span className="info-card__foot">
            <span>{t('listings.paySub')}</span>
            <span className="round-btn">
              <Icon name="arrowRight" size={20} />
            </span>
          </span>
        </button>
      </div>

      {/* Парк не участвует в сделке — лучше сказать это прямо и сразу,
          чем разбирать потом, кто кому что обещал. */}
      <p className="muted">{t('listings.disclaimer')}</p>
    </div>
  );
}

/** Справка: «Как это работает?» и «График выплат». */
function InfoPage({ kind, onBack }: { kind: 'how' | 'payouts'; onBack: () => void }) {
  const paragraphs = (kind === 'how' ? t('listings.howText') : t('listings.payText')).split('\n');
  return (
    <div className="screen">
      <HeroBanner
        variant={kind === 'how' ? 'rent' : 'friends'}
        title={kind === 'how' ? t('listings.howTitle') : t('listings.payTitle')}
        subtitle={kind === 'how' ? t('listings.howSub') : t('listings.paySub')}
      />
      <Card>
        {paragraphs.map((text, i) => (
          <p key={i} style={{ margin: i === 0 ? 0 : '12px 0 0' }}>
            {text}
          </p>
        ))}
      </Card>
      <button className="btn btn--secondary" onClick={onBack}>
        {t('common.back')}
      </button>
    </div>
  );
}

/** «Пока пусто» с плиткой-рупором. */
function EmptyCard({ text }: { text: string }) {
  return (
    <Card>
      <div className="empty-card">
        <IconTile icon="megaphone" size="lg" />
        <div>
          <div className="empty-card__title">{t('listings.emptyTitle')}</div>
          <div className="muted">{text}</div>
        </div>
      </div>
    </Card>
  );
}

function ListingsList({ kind, onOpen }: { kind: ListingKind; onOpen: (id: string) => void }) {
  const q = useQuery({ queryKey: ['listings', kind], queryFn: () => api.listings(kind) });

  if (q.isPending) return <Centered />;
  if (q.isError) return <Failed error={q.error} onRetry={() => q.refetch()} />;
  if (q.data.items.length === 0) return <EmptyCard text={t('listings.empty')} />;

  return (
    <>
      {q.data.items.map((item) => (
        <ListingCard key={item.id} listing={item} onOpen={() => onOpen(item.id)} />
      ))}
    </>
  );
}

function MyListings({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useQuery({ queryKey: ['listings', 'mine'], queryFn: () => api.myListings() });

  if (q.isPending) return <Centered />;
  if (q.isError) return <Failed error={q.error} onRetry={() => q.refetch()} />;
  if (q.data.length === 0) return <EmptyCard text={t('listings.emptyMine')} />;

  return (
    <>
      {q.data.map((item) => (
        <ListingCard key={item.id} listing={item} onOpen={() => onOpen(item.id)} showStatus />
      ))}
    </>
  );
}

function ListingCard({
  listing,
  onOpen,
  showStatus = false,
}: {
  listing: Listing;
  onOpen: () => void;
  showStatus?: boolean;
}) {
  return (
    <Card onClick={onOpen}>
      {listing.photos.length > 0 && (
        <div className="listing__photos">
          {listing.photos.slice(0, 3).map((url) => (
            <img key={url} className="listing__photo" src={url} alt="" loading="lazy" />
          ))}
        </div>
      )}
      <div className="listing__title">{carTitle(listing)}</div>
      {listing.price !== null && (
        <div className="listing__price">{priceText(listing.price, listing.pricePeriod)}</div>
      )}
      {listing.city && <div className="muted">{listing.city}</div>}
      {showStatus && <div className="muted">{t(`listings.status.${listing.status}`)}</div>}
      {listing.author.isParkDriver && <span className="badge badge--ok">{t('listings.parkDriver')}</span>}
    </Card>
  );
}

function ListingDetails({ id, onBack }: { id: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['listing', id], queryFn: () => api.listing(id) });
  const [reported, setReported] = useState(false);

  const act = useMutation<Listing | { ok: true }, unknown, 'close' | 'reopen' | 'delete'>({
    mutationFn: (what) =>
      what === 'close'
        ? api.closeListing(id)
        : what === 'reopen'
          ? api.reopenListing(id)
          : api.deleteListing(id),
    onSuccess: (_, what) => {
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      if (what === 'delete') onBack();
      else void q.refetch();
    },
  });

  const report = useMutation({
    mutationFn: (reason: string) => api.reportListing(id, reason),
    onSuccess: () => setReported(true),
  });

  if (q.isPending) return <Centered />;
  if (q.isError) return <Failed error={q.error} onRetry={() => q.refetch()} />;

  const l = q.data;

  return (
    <div className="screen">
      <button className="btn btn--secondary" onClick={onBack}>
        {t('common.back')}
      </button>

      {l.photos.length > 0 && (
        <div className="listing__photos">
          {l.photos.map((url) => (
            <img key={url} className="listing__photo" src={url} alt="" />
          ))}
        </div>
      )}

      <Card>
        <div className="listing__title">{carTitle(l)}</div>
        {l.price !== null && (
          <div className="listing__price">{priceText(l.price, l.pricePeriod)}</div>
        )}
        {l.city && <div className="muted">{l.city}</div>}
        <p className="listing__terms">{l.terms}</p>
        <div className="muted">
          {l.author.firstName}
          {l.author.isParkDriver ? ` · ${t('listings.parkDriver')}` : ''}
        </div>
      </Card>

      {!l.isMine && <ContactButtons listing={l} />}

      {l.isMine ? (
        <>
          {l.status === 'ACTIVE' ? (
            <button className="btn btn--secondary" disabled={act.isPending} onClick={() => act.mutate('close')}>
              {t('listings.close')}
            </button>
          ) : l.status === 'CLOSED' ? (
            <button className="btn btn--secondary" disabled={act.isPending} onClick={() => act.mutate('reopen')}>
              {t('listings.reopen')}
            </button>
          ) : (
            <Banner kind="error">{t('listings.hidden')}</Banner>
          )}
          <button className="btn btn--secondary" disabled={act.isPending} onClick={() => act.mutate('delete')}>
            {t('listings.delete')}
          </button>
          {act.isError && <Banner kind="error">{errorText((act.error as ApiFailure).code)}</Banner>}
        </>
      ) : reported ? (
        <Banner>{t('listings.reported')}</Banner>
      ) : (
        <button
          className="btn btn--secondary"
          disabled={report.isPending}
          onClick={() => {
            const reason = window.prompt(t('listings.reportReason'));
            if (reason && reason.trim().length >= 3) report.mutate(reason.trim());
          }}
        >
          {t('listings.report')}
        </button>
      )}
    </div>
  );
}

/** Связь — то, ради чего человек открыл объявление. Показываем всё, что дал автор. */
function ContactButtons({ listing }: { listing: Listing }) {
  const { telegram, whatsapp, phone } = listing.contact;

  return (
    <>
      {telegram && (
        <button
          className="btn btn--primary"
          onClick={() => {
            const url = `https://t.me/${telegram}`;
            tg()?.openTelegramLink?.(url) ?? window.open(url, '_blank');
          }}
        >
          {t('listings.writeTelegram')}
        </button>
      )}
      {whatsapp && (
        <a className="btn btn--secondary" href={`https://wa.me/${whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">
          {t('listings.writeWhatsapp')}
        </a>
      )}
      {phone && (
        <a className="btn btn--secondary" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
          {t('listings.call')} {phone}
        </a>
      )}
    </>
  );
}

function ListingForm({ kind, onDone }: { kind: ListingKind; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [price, setPrice] = useState('');
  const [period, setPeriod] = useState<ListingPeriod>('DAY');
  const [city, setCity] = useState('');
  const [terms, setTerms] = useState('');
  const [useTelegram, setUseTelegram] = useState(true);
  const [whatsapp, setWhatsapp] = useState('');
  const [phone, setPhone] = useState('');
  const [photos, setPhotos] = useState<Array<{ base64: string; previewUrl: string }>>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const listing = await api.createListing({
        kind,
        brand: brand.trim() || undefined,
        model: model.trim() || undefined,
        year: year ? Number(year) : undefined,
        price: price ? Number(price.replace(/\D/g, '')) : undefined,
        pricePeriod: period,
        city: city.trim() || undefined,
        terms: terms.trim(),
        contactTelegram: useTelegram,
        contactWhatsapp: whatsapp.trim() || undefined,
        contactPhone: phone.trim() || undefined,
      });
      // Фотографии отправляем по одной: так не упираемся в размер запроса
      // и видно, на какой именно что-то пошло не так.
      for (const photo of photos) {
        await api.addListingPhoto(listing.id, photo.base64, 'image/jpeg');
      }
      return listing;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      haptic('success');
      onDone();
    },
  });

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setPhotoError(null);
    const room = 5 - photos.length;
    try {
      const prepared = await Promise.all(Array.from(files).slice(0, room).map(preparePhoto));
      setPhotos((prev) => [...prev, ...prepared]);
    } catch (e) {
      setPhotoError((e as Error).message);
    }
  }

  const hasContact = useTelegram || whatsapp.trim().length > 0 || phone.trim().length > 0;
  const canSubmit = terms.trim().length >= 10 && hasContact && !create.isPending;

  return (
    <div className="screen">
      <button className="btn btn--secondary" onClick={onDone}>
        {t('common.back')}
      </button>

      <div className="section-title">
        {kind === 'OFFER' ? t('listings.postOffer') : t('listings.postWanted')}
      </div>

      {kind === 'OFFER' && (
        <>
          <div className="field">
            <label className="field__label">{t('listings.brand')}</label>
            <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Toyota" />
          </div>
          <div className="field">
            <label className="field__label">{t('listings.model')}</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="Prius" />
          </div>
          <div className="field">
            <label className="field__label">{t('listings.year')}</label>
            <input className="input" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="2018" />
          </div>
        </>
      )}

      <div className="field">
        <label className="field__label">{t('listings.price')}</label>
        <input
          className="input"
          inputMode="numeric"
          value={price}
          onChange={(e) => setPrice(e.target.value.replace(/\D/g, '').slice(0, 9))}
          placeholder="15000"
        />
      </div>

      <div className="btn-group">
        {(['DAY', 'WEEK', 'MONTH'] as const).map((p) => (
          <button
            key={p}
            className={`btn ${period === p ? 'btn--primary' : 'btn--secondary'}`}
            onClick={() => setPeriod(p)}
          >
            {t(`listings.period.${p}`)}
          </button>
        ))}
      </div>

      <div className="field">
        <label className="field__label">{t('listings.city')}</label>
        <input className="input" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Երևան" />
      </div>

      <div className="field">
        <label className="field__label">{t('listings.terms')}</label>
        <textarea
          className="input"
          rows={5}
          value={terms}
          onChange={(e) => setTerms(e.target.value.slice(0, 2000))}
          placeholder={t('listings.termsHint')}
        />
      </div>

      {kind === 'OFFER' && (
        <>
          <div className="section-title">{t('listings.photos')}</div>
          <div className="listing__photos">
            {photos.map((p, i) => (
              <div className="photo-slot" key={p.previewUrl}>
                <img src={p.previewUrl} alt="" />
                <button
                  className="photo-slot__remove"
                  onClick={() => setPhotos((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          {photos.length < 5 && (
            <label className="btn btn--secondary">
              {t('listings.addPhoto')}
              <input
                type="file"
                accept="image/*"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => void pick(e.target.files)}
              />
            </label>
          )}
          {photoError && <Banner kind="error">{photoError}</Banner>}
        </>
      )}

      <div className="section-title">{t('listings.contacts')}</div>
      <label className="row">
        <span className="row__label">{t('listings.viaTelegram')}</span>
        <input type="checkbox" checked={useTelegram} onChange={(e) => setUseTelegram(e.target.checked)} />
      </label>
      <div className="field">
        <label className="field__label">{t('listings.whatsapp')}</label>
        <input className="input" inputMode="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="+374 77 123456" />
      </div>
      <div className="field">
        <label className="field__label">{t('listings.phone')}</label>
        <input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+374 77 123456" />
      </div>
      {!hasContact && <Banner kind="error">{t('listings.needContact')}</Banner>}

      {create.isError && <Banner kind="error">{errorText((create.error as ApiFailure).code)}</Banner>}

      <button className="btn btn--primary" disabled={!canSubmit} onClick={() => create.mutate()}>
        {create.isPending ? t('common.loading') : t('listings.publish')}
      </button>
    </div>
  );
}

function carTitle(l: Listing): string {
  const name = [l.brand, l.model, l.year].filter(Boolean).join(' ');
  return name || (l.kind === 'OFFER' ? t('listings.carNoName') : t('listings.wantedNoName'));
}

function priceText(price: number, period: ListingPeriod): string {
  return `${formatDram(price)} / ${t(`listings.periodShort.${period}`)}`;
}

function Centered() {
  return (
    <div className="center">
      <Spinner />
    </div>
  );
}

function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <>
      <Banner kind="error">{errorText((error as { code?: string })?.code)}</Banner>
      <button className="btn btn--secondary" onClick={onRetry}>
        {t('common.retry')}
      </button>
    </>
  );
}
