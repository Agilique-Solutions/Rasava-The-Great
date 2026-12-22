import { useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ArrowLeft } from 'lucide-react';
import { RasavaLogo } from '@/icons';
import { rasavaApi } from '@/lib/api';
import type { LoginResponse, TerminalConfig } from '@/lib/types';

const pageStyle: CSSProperties = {
  minHeight: '100vh',
  backgroundImage: "url('./Rasava_Login_Bg.png')",
  backgroundSize: 'cover',
  backgroundPosition: 'center',
  backgroundRepeat: 'no-repeat',
};

export interface SetupWizardPageProps {
  config: TerminalConfig;
  onBack: () => void;
  onInitialized: (session: LoginResponse) => void;
}

export function SetupWizardPage({
  config,
  onBack,
  onInitialized,
}: SetupWizardPageProps) {
  const [outletName, setOutletName] = useState('Rasava Kitchen');
  const [outletCode, setOutletCode] = useState('N01');
  const [hubCode, setHubCode] = useState('HUB-N01-MAIN');
  const [countryCode, setCountryCode] = useState('IN');
  const [regionCode, setRegionCode] = useState('27');
  const [currencyCode, setCurrencyCode] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [taxId, setTaxId] = useState('');
  const [licenseNo, setLicenseNo] = useState('');
  const [ownerName, setOwnerName] = useState('Outlet Owner');
  const [ownerUsername, setOwnerUsername] = useState('owner');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerPin, setOwnerPin] = useState('1234');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const setupMutation = useMutation({
    mutationFn: async () => {
      await rasavaApi.initializeOutlet(config.serverUrl, {
        outlet_code: outletCode.trim().toUpperCase(),
        name: outletName.trim(),
        region_code: regionCode.trim(),
        country_code: countryCode.trim().toUpperCase(),
        currency_code: currencyCode.trim().toUpperCase(),
        currency_symbol: currencySymbol.trim(),
        minor_unit_decimals: 2,
        locale: 'en-IN',
        license_label: 'License',
        license_no: licenseNo.trim(),
        tax_id: taxId.trim(),
        grievance_email: '',
        hub_code: hubCode.trim(),
        device_code: '1',
        tz_offset_minutes: 330,
        day_cutoff_hhmm: '04:00',
        fy_start_month: 4,
        tax_registration_type: 'REGULAR',
        tax_enabled: true,
        tax_pricing_mode: 'EXCLUSIVE',
        round_off_mode: 'NEAREST_WHOLE',
        invoice_number_template: '{FY}{OUTLET}{DOC}{DEV}/{SEQ6}',
        session_ttl_hours: 14,
        kds_warning_min: 10,
        kds_overdue_min: 20,
        default_credit_term_days: 7,
        block_overdue_credit: true,
        owner: {
          username: ownerUsername.trim(),
          name: ownerName.trim(),
          password: ownerPassword,
          pin: ownerPin.trim() || null,
        },
        tax_groups: [
          {
            name: 'GST 5%',
            tax_regime: 'GST',
            is_default: true,
            components: [
              {
                code: 'CGST',
                name: 'Central GST',
                rate_bps: 250,
                applies_interstate_only: false,
                applies_intrastate_only: true,
              },
              {
                code: 'SGST',
                name: 'State GST',
                rate_bps: 250,
                applies_interstate_only: false,
                applies_intrastate_only: true,
              },
              {
                code: 'IGST',
                name: 'Integrated GST',
                rate_bps: 500,
                applies_interstate_only: true,
                applies_intrastate_only: false,
              },
            ],
          },
        ],
        channels: [
          {
            code: 'DINE_IN',
            label: 'Dine-In',
            requires_table: true,
            requires_address: false,
            requires_phone: false,
            is_active: true,
            display_order: 1,
          },
          {
            code: 'TAKEAWAY',
            label: 'Takeaway',
            requires_table: false,
            requires_address: false,
            requires_phone: false,
            is_active: true,
            display_order: 2,
          },
          {
            code: 'DELIVERY',
            label: 'Delivery',
            requires_table: false,
            requires_address: true,
            requires_phone: true,
            is_active: true,
            display_order: 3,
          },
        ],
        payment_methods: [
          {
            code: 'CASH',
            name: 'Cash',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 1,
          },
          {
            code: 'UPI_STATIC_REF',
            name: 'UPI QR / Ref',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 2,
          },
          {
            code: 'CARD_EDC',
            name: 'Card / EDC',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 3,
          },
          {
            code: 'KHATA',
            name: 'Khata Credit',
            is_credit: true,
            requires_reference: false,
            requires_customer: true,
            is_active: true,
            display_order: 4,
          },
        ],
        kitchen_stations: [
          { code: 'MAIN', name: 'Main Kitchen', display_order: 1, is_active: true },
          { code: 'TANDOOR', name: 'Tandoor', display_order: 2, is_active: true },
          { code: 'BAR', name: 'Bar & Beverages', display_order: 3, is_active: true },
        ],
        cancellation_reasons: [
          { reason: 'Guest changed mind', display_order: 1, is_active: true },
          { reason: 'Wrong item punched', display_order: 2, is_active: true },
          { reason: 'Kitchen out of stock', display_order: 3, is_active: true },
        ],
        print_profiles: [
          {
            target: 'BILL',
            receipt_layout: 'standard',
            paper_width_mm: 80,
            paper_chars_per_line: 42,
            header_text: outletName.trim().toUpperCase(),
            footer_text: 'Thank you for dining with us!',
            show_tax_breakdown: true,
            show_customer_details: true,
            show_kot_item_prices: false,
            auto_print: true,
            copies: 1,
          },
        ],
      });

      return rasavaApi.login(config.serverUrl, {
        username: ownerUsername.trim(),
        password: ownerPassword,
        device_id: config.deviceId,
      });
    },
    onSuccess: (session) => onInitialized(session),
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Initialization failed');
    },
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!outletName.trim() || !ownerUsername.trim() || !ownerPassword) {
      setErrorMsg('Outlet name, owner username, and password are required.');
      return;
    }
    setupMutation.mutate();
  };

  return (
    <Center axis="both" padding={6} style={pageStyle}>
      <Card padding={6} width="100%" maxWidth={860} elevation="low">
        <form onSubmit={handleSubmit} style={{ width: '100%' }}>
          <VStack gap={5} width="100%">
            <HStack justify="between" vAlign="center" width="100%">
              <HStack gap={2} vAlign="center">
                <Icon icon={RasavaLogo} color="accent" />
                <VStack gap={0.5}>
                  <Heading level={4} weight="bold">
                    Initialize Rasava Outlet
                  </Heading>
                  <Text type="supporting" color="secondary">
                    Server: {config.serverUrl}
                  </Text>
                </VStack>
              </HStack>
              <Button
                label="Back"
                variant="ghost"
                size="sm"
                icon={<Icon icon={ArrowLeft} size="sm" />}
                onClick={onBack}
              />
            </HStack>

            <Grid columns={{ minWidth: 260, max: 2, repeat: 'fit' }} gap={6} width="100%">
              <FormLayout>
                <TextInput
                  label="Outlet Name"
                  value={outletName}
                  onChange={setOutletName}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="Outlet Code (3 chars)"
                  value={outletCode}
                  onChange={setOutletCode}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="mDNS Hub Code"
                  value={hubCode}
                  onChange={setHubCode}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="Country / Region Code"
                  value={`${countryCode}:${regionCode}`}
                  onChange={(v) => {
                    const [c, r] = v.split(':');
                    setCountryCode(c ?? 'IN');
                    setRegionCode(r ?? '27');
                  }}
                  width="100%"
                />
                <TextInput
                  label="Currency Code / Symbol"
                  value={`${currencyCode}:${currencySymbol}`}
                  onChange={(v) => {
                    const [c, s] = v.split(':');
                    setCurrencyCode(c ?? 'INR');
                    setCurrencySymbol(s ?? '₹');
                  }}
                  width="100%"
                />
              </FormLayout>

              <FormLayout>
                <TextInput
                  label="Owner Full Name"
                  value={ownerName}
                  onChange={setOwnerName}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="Owner Username"
                  value={ownerUsername}
                  onChange={setOwnerUsername}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="Owner Password"
                  type="password"
                  value={ownerPassword}
                  onChange={setOwnerPassword}
                  status={errorMsg ? { type: 'error', message: errorMsg } : undefined}
                  isRequired
                  width="100%"
                />
                <TextInput
                  label="Owner Quick PIN (4–6 digits)"
                  type="password"
                  value={ownerPin}
                  onChange={setOwnerPin}
                  width="100%"
                />
                <TextInput
                  label="Tax ID / License No (optional)"
                  value={taxId || licenseNo}
                  onChange={(v) => {
                    setTaxId(v);
                    setLicenseNo(v);
                  }}
                  width="100%"
                />
              </FormLayout>
            </Grid>

            <Button
              type="submit"
              label="Initialize & Sign In"
              variant="primary"
              size="lg"
              width="100%"
              isLoading={setupMutation.isPending}
            />
          </VStack>
        </form>
      </Card>
    </Center>
  );
}
