import { Card, Icon } from '../components/ui';

export function Placeholder({ title, icon }: { title: string; icon: string }) {
  return (
    <div className="p-space-lg">
      <Card className="p-space-2xl flex flex-col items-center text-center gap-space-sm">
        <Icon name={icon} className="text-4xl text-secondary" />
        <h1 className="font-headline-md text-headline-md text-on-surface">{title}</h1>
        <p className="font-body-md text-body-md text-on-surface-variant">This screen comes in a later step.</p>
      </Card>
    </div>
  );
}
