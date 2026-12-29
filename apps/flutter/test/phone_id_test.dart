import 'package:delta_flutter/core/storage/token_storage.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a phone keeps its id after signing out and restarting', () async {
    FlutterSecureStorage.setMockInitialValues({});
    final storage = TokenStorage();
    final ids = await Future.wait([storage.getPhoneId(), storage.getPhoneId()]);
    expect(ids[0], matches(RegExp(r'^[0-9a-f]{32}$')));
    expect(ids[1], ids[0]);
    await storage.setTokens(accessToken: 'a', refreshToken: 'r');
    await storage.clear();
    expect(await TokenStorage().getPhoneId(), ids[0]);

    FlutterSecureStorage.setMockInitialValues({});
    expect(await TokenStorage().getPhoneId(), isNot(ids[0]));
  });
}
