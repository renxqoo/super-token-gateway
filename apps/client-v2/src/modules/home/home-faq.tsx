import { ContentRichText } from '../../components/content';
import { FaqItem, FaqList } from '../../components/ui/faq';
import type { PublicHome } from './published-home-contract';

export function HomeFaq({ home }: { home: PublicHome }) {
  if (home.faq.items.length === 0) return null;
  return (
    <section className="mx-auto max-w-[1192px] px-6 py-16" id="faq">
      <h2 className="mb-8 font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-[#0B0E14] sm:text-[38px] dark:text-foreground">
        {home.faq.title}
      </h2>
      <FaqList>
        {home.faq.items.map((item, idx) => (
          <FaqItem key={item.id} index={idx} defaultOpen={idx === 0} question={item.question}>
            <ContentRichText content={item.answer} />
          </FaqItem>
        ))}
      </FaqList>
    </section>
  );
}
