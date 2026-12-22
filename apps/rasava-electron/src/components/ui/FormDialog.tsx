import type { ReactNode } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader, type DialogPurpose } from '@astryxdesign/core/Dialog';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

export interface FormDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  width?: number | string;
  purpose?: DialogPurpose;
  isScrollable?: boolean;
  errorTitle?: string;
  errorMessage?: string | null;
  onDismissError?: () => void;
  footer?: ReactNode;
  cancelLabel?: string;
  submitLabel?: string;
  submitVariant?: 'primary' | 'destructive' | 'secondary';
  submitIcon?: ReactNode;
  isSubmitting?: boolean;
  isSubmitDisabled?: boolean;
  onSubmit?: () => void;
  children: ReactNode;
}

/**
 * Standardized modal form dialog built on Astryx Dialog, Layout,
 * DialogHeader, LayoutContent, and LayoutFooter with error banner support.
 */
export function FormDialog({
  isOpen,
  onClose,
  title,
  subtitle,
  width = 440,
  purpose = 'form',
  isScrollable = true,
  errorTitle = 'Action Failed',
  errorMessage,
  onDismissError,
  footer,
  cancelLabel = 'Cancel',
  submitLabel = 'Save',
  submitVariant = 'primary',
  submitIcon,
  isSubmitting = false,
  isSubmitDisabled = false,
  onSubmit,
  children,
}: FormDialogProps) {
  const resolvedFooter =
    footer !== undefined ? (
      footer
    ) : onSubmit ? (
      <HStack gap={2} justify="end" width="100%">
        <Button label={cancelLabel} variant="ghost" size="md" onClick={onClose} />
        <Button
          label={submitLabel}
          variant={submitVariant}
          size="md"
          icon={submitIcon}
          isLoading={isSubmitting}
          isDisabled={isSubmitDisabled}
          onClick={onSubmit}
        />
      </HStack>
    ) : null;

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      purpose={purpose}
      width={width}
    >
      <Layout
        header={
          <DialogHeader
            title={title}
            subtitle={subtitle}
            onOpenChange={(open) => !open && onClose()}
            hasDivider
          />
        }
        content={
          <LayoutContent padding={4} isScrollable={isScrollable}>
            <VStack gap={3} width="100%">
              {errorMessage && (
                <Banner
                  status="error"
                  title={errorTitle}
                  description={errorMessage}
                  onDismiss={onDismissError}
                />
              )}
              {children}
            </VStack>
          </LayoutContent>
        }
        footer={
          resolvedFooter ? (
            <LayoutFooter padding={4} hasDivider>
              {resolvedFooter}
            </LayoutFooter>
          ) : undefined
        }
      />
    </Dialog>
  );
}

export function ManagerPinInput({
  value,
  onChange,
  label = 'Manager PIN',
  placeholder = 'Required if operator lacks permission',
  description,
  isRequired = false,
  isOptional = !isRequired,
  size = 'sm',
  width = '100%',
}: {
  value: string;
  onChange: (pin: string) => void;
  label?: string;
  placeholder?: string;
  description?: string;
  isRequired?: boolean;
  isOptional?: boolean;
  size?: 'sm' | 'md' | 'lg';
  width?: number | string;
}) {
  return (
    <TextInput
      label={label}
      type="password"
      placeholder={placeholder}
      description={description}
      isRequired={isRequired}
      isOptional={isOptional}
      value={value}
      onChange={onChange}
      size={size}
      width={width}
      autoComplete="off"
    />
  );
}
