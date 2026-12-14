import { Field } from '@base-ui/react/field';
import { Icon } from '../../components/ui/icon';

export function AuthFieldFeedback({ message }: { message: string }) {
  return (
    <Field.Validity>
      {({ validity }) => (
        <Field.Error
          role="alert"
          className="flex items-start gap-2 text-sm leading-5 text-destructive [overflow-wrap:anywhere]"
          render={(props) => (
            <div {...props}>
              <Icon name="alert-triangle" className="mt-0.5 [&_svg]:size-4" />
              <span>{validity.valueMissing ? message : props.children}</span>
            </div>
          )}
        />
      )}
    </Field.Validity>
  );
}
