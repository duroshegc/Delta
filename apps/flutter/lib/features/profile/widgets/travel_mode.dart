import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geocoding/geocoding.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/location.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../wallet/wallet_provider.dart';
import '../profile_provider.dart';

const travelCost = 20;

Future<void> openTravelMode(BuildContext context) async {
  final buy = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (_) => const TravelMode(),
  );
  if (buy == true && context.mounted) {
    await context.push('/wallet/packages');
    if (context.mounted) await openTravelMode(context);
  }
}

final cityLookupProvider = Provider((ref) => _findCity);

Future<MemberPlace> _findCity(String query) async {
  final coder = Geocoding();
  final result = (await coder.locationFromAddress(query)).first;
  final place = (await coder.placemarkFromCoordinates(result.latitude, result.longitude)).first;
  final city = (place.locality ?? place.subAdministrativeArea ?? '').trim();
  final code = place.isoCountryCode?.toUpperCase();
  if (city.isEmpty || code == null || code.length != 2) throw const FormatException();
  return MemberPlace(
    latitude: result.latitude,
    longitude: result.longitude,
    city: city,
    country: code,
  );
}

class TravelMode extends ConsumerStatefulWidget {
  const TravelMode({super.key});
  @override
  ConsumerState<TravelMode> createState() => _TravelModeState();
}

class _TravelModeState extends ConsumerState<TravelMode> {
  final query = TextEditingController();
  MemberPlace? preview;
  bool busy = false;
  String? error;
  String? requestId;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (mounted) ref.read(walletProvider.notifier).load();
    });
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  Future<void> _lookup() async {
    if (busy || query.text.trim().isEmpty) return;
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      error = null;
      preview = null;
      requestId = null;
    });
    try {
      final place = await ref
          .read(cityLookupProvider)(query.text.trim())
          .timeout(const Duration(seconds: 12));
      if (mounted) setState(() => preview = place);
    } catch (_) {
      if (mounted) setState(() => error = 'Could not find that city. Try including the country.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _save(MemberPlace? place, int cost) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    final key = DateTime.now().microsecondsSinceEpoch.toString();
    try {
      await ref
          .read(profileProvider.notifier)
          .travel(place, cost, place == null ? key : (requestId ??= key));
      if (!mounted) return;
      ref.read(walletProvider.notifier).load();
      Navigator.pop(context);
    } catch (err) {
      if (mounted) setState(() => error = getApiErrorMessage(err, 'Could not update Travel Mode'));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider).profile;
    final balance = ref.watch(walletProvider).balance?.balance;
    final pass = profile?.hasTravelPass ?? false;
    final included = !pass && (profile?.isPro ?? false);
    final cost = pass || included ? 0 : travelCost;
    final short = cost > 0 && balance != null && balance < cost;
    return SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(24, 4, 24, MediaQuery.viewInsetsOf(context).bottom + 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: AppSpacing.md,
          children: [
            Text('Travel Mode', style: AppTypography.h1),
            Text(
              included
                  ? 'Part of Delta Pro. Explore another city, and switch as often as you like.'
                  : pass
                  ? 'Switch cities at no extra cost until ${DateFormat.yMMMd().add_jm().format(profile!.travelUntil!)}.'
                  : 'Explore another city for 7 days. $travelCost delts once, no automatic renewal.',
            ),
            const Text(
              'Discovery will show you as visiting. Your device location and live calls stay unchanged.',
            ),
            if (profile?.visiting case final city?)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.flight_land),
                title: Text('Visiting $city'),
                trailing: TextButton(
                  onPressed: busy ? null : () => _save(null, 0),
                  child: const Text('Turn off'),
                ),
              ),
            TextField(
              controller: query,
              enabled: !busy,
              textInputAction: TextInputAction.search,
              onChanged: (_) => setState(() {
                preview = null;
                error = null;
              }),
              onSubmitted: (_) => _lookup(),
              decoration: InputDecoration(
                labelText: 'City and country',
                hintText: 'Lisbon, Portugal',
                suffixIcon: IconButton(
                  tooltip: 'Find city',
                  icon: const Icon(Icons.search),
                  onPressed: _lookup,
                ),
              ),
            ),
            if (busy) const LinearProgressIndicator(),
            if (error != null)
              Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            if (preview case final place?) ...[
              Text('${place.city}, ${place.country}', style: AppTypography.h2),
              if (balance != null && cost > 0) Text('Your balance: $balance delts'),
              PrimaryButton(
                title: short
                    ? 'Top up delts'
                    : cost == 0
                    ? 'Use this city'
                    : 'Start 7 days for $cost delts',
                disabled: busy,
                onPressed: short ? () => Navigator.pop(context, true) : () => _save(place, cost),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
