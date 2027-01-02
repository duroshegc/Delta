import 'dart:convert';
import 'dart:ui';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:phone_numbers_parser/phone_numbers_parser.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';
import '../discovery/discovery_provider.dart';
import '../live_match/call_plans.dart';

/// "Hide me from people I know". Names never leave the phone, and numbers and
/// addresses only scrambled, in the form lib/known-people.ts on the server compares.
String _scramble(String value) => sha256.convert(utf8.encode(value)).toString();

/// Null when it is no address.
String? emailHash(String text) {
  final email = text.trim().toLowerCase();
  return RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email) ? _scramble('mailto:$email') : null;
}

/// Null when it is no phone number. Without a country code it is read as a
/// number of [country], the one this phone is set to.
String? phoneHash(String text, {String? country}) {
  final digits = text.replaceAll(RegExp(r'[^\d+]'), '');
  if (digits.length < 6) return null;
  try {
    final number = PhoneNumber.parse(
      text,
      callerCountry: IsoCode.values.where((code) => code.name == country?.toUpperCase()).firstOrNull,
    );
    return number.isValid() ? _scramble('tel:${number.international}') : null;
  } catch (_) {
    return null;
  }
}

/// The phone's contacts. Apart, so that tests can do without a phone.
class PhoneContacts {
  Future<bool> allowed() async => _may(await FlutterContacts.permissions.check(PermissionType.read));

  /// Shows the system's question, where it still may.
  Future<bool> ask() async => _may(await FlutterContacts.permissions.request(PermissionType.read));

  Future<void> openSettings() => FlutterContacts.permissions.openSettings();

  static bool _may(PermissionStatus status) =>
      status == PermissionStatus.granted || status == PermissionStatus.limited;

  String? get country => PlatformDispatcher.instance.locale.countryCode;

  Future<Set<String>> hashes() async {
    final contacts = await FlutterContacts.getAll(
      properties: {ContactProperty.phone, ContactProperty.email},
    );
    return {
      for (final contact in contacts) ...[
        for (final phone in contact.phones) ?phoneHash(phone.normalizedNumber ?? phone.number, country: country),
        for (final email in contact.emails) ?emailHash(email.address),
      ],
    };
  }
}

final phoneContactsProvider = Provider<PhoneContacts>((_) => PhoneContacts());

class KnownPeople {
  const KnownPeople({this.on = false, this.contacts = 0, this.addedByHand = 0, this.hasPhone = false});

  final bool on;

  /// Numbers and addresses, not people. It does not say who of them is on Delta.
  final int contacts;
  final int addedByHand;

  /// Their own number, so that others who saved it are kept away too.
  final bool hasPhone;

  factory KnownPeople.fromJson(Map<String, dynamic> json) => KnownPeople(
        on: json['on'] == true,
        contacts: (json['contacts'] as num?)?.toInt() ?? 0,
        addedByHand: (json['addedByHand'] as num?)?.toInt() ?? 0,
        hasPhone: json['hasPhone'] == true,
      );
}

class KnownPeopleApi {
  KnownPeopleApi(this._client);

  final ApiClient _client;
  static const _path = '/users/me/known-people';

  /// The server takes no more than this.
  static const mostContacts = 10000;

  Future<KnownPeople> get() => _send('GET', '');
  Future<KnownPeople> setContacts(Set<String> hashes) =>
      _send('PUT', '/contacts', {'hashes': hashes.take(mostContacts).toList()});
  Future<KnownPeople> addByHand(String hash) => _send('POST', '/by-hand', {'hashes': [hash]});
  Future<KnownPeople> clearByHand() => _send('DELETE', '/by-hand');
  Future<KnownPeople> setPhone(String? hash) => _send('PUT', '/phone', {'hash': hash});
  Future<KnownPeople> turnOff() => _send('DELETE', '');

  Future<KnownPeople> _send(String method, String path, [Object? data]) async {
    final res = await _client.dio.request<Map<String, dynamic>>(
      '$_path$path',
      data: data,
      options: Options(method: method),
    );
    return KnownPeople.fromJson(res.data!);
  }
}

final knownPeopleApiProvider = Provider<KnownPeopleApi>((ref) => KnownPeopleApi(ref.watch(apiClientProvider)));

class KnownPeopleNotifier extends AsyncNotifier<KnownPeople> {
  /// What this phone sent last, and for whom. Set while it is on.
  static const _key = 'delta.known_people';
  static const _storage = FlutterSecureStorage();

  @override
  Future<KnownPeople> build() {
    ref.watch(authProvider.select((auth) => auth.user?.id));
    return ref.read(knownPeopleApiProvider).get();
  }

  PhoneContacts get _phone => ref.read(phoneContactsProvider);
  KnownPeopleApi get _api => ref.read(knownPeopleApiProvider);

  /// Other people may be seen now, so those already on the screens go.
  void _set(KnownPeople now) {
    state = AsyncData(now);
    final deck = ref.read(discoveryProvider);
    if (deck.loading || deck.cards.isNotEmpty) ref.read(discoveryProvider.notifier).show(deck.filter);
    ref.invalidate(callPlansProvider);
  }

  /// Works without the contacts too: people can be added by hand then.
  Future<void> turnOn() async {
    final hashes = await _phone.ask() ? await _phone.hashes() : <String>{};
    _set(await _api.setContacts(hashes));
    await _storage.write(key: _key, value: _mark(hashes));
  }

  Future<void> turnOff() async {
    _set(await _api.turnOff());
    await _storage.delete(key: _key);
  }

  Future<void> addByHand(String hash) async => _set(await _api.addByHand(hash));
  Future<void> clearByHand() async => _set(await _api.clearByHand());
  Future<void> setPhone(String? hash) async => _set(await _api.setPhone(hash));

  /// Sends the contacts again if they changed since. At every start, and only
  /// from a phone that turned it on.
  Future<void> keepUp() async {
    try {
      final last = await _storage.read(key: _key);
      if (last == null || !last.startsWith('$_account:') || !await _phone.allowed()) return;
      final hashes = await _phone.hashes();
      final mark = _mark(hashes);
      if (mark == last) return;
      // Turned off on another phone meanwhile.
      if (!(await _api.get()).on) return await _storage.delete(key: _key);
      final now = await _api.setContacts(hashes);
      if (ref.mounted) _set(now);
      await _storage.write(key: _key, value: mark);
    } catch (_) {
      // Tried again at the next start.
    }
  }

  String get _account => ref.read(authProvider).user?.id ?? '';
  String _mark(Set<String> hashes) => '$_account:${_scramble((hashes.toList()..sort()).join())}';
}

final knownPeopleProvider =
    AsyncNotifierProvider<KnownPeopleNotifier, KnownPeople>(KnownPeopleNotifier.new, retry: (_, _) => null);
